// A small Firestore Security Rules evaluator for tests, with an EXPRESSION
// COUNTER.
//
// tests/helpers/cel.mjs evaluates one condition at a time with stubbed
// helpers. This file goes one step further: it loads the WHOLE firestore.rules,
// resolves every `function` (including those declared inside a match block),
// runs the real `allow` condition of a path against a simulated request —
// get()/exists() on the state before the write, getAfter()/existsAfter() on
// the state after the whole batch — and counts every expression node it
// evaluates.
//
// Why the counter: Firestore refuses a request once its rules evaluate more
// than 1,000 expressions, and that refusal reaches the client as a plain
// PERMISSION_DENIED. A rule can therefore be LOGICALLY right and still deny.
// The count here is an estimate (the production engine's exact accounting is
// not documented); it is meant to compare paths against each other and to
// catch a rule growing past a safe margin, not to reproduce Google's number to
// the unit. The official emulator (tests/emulator/, CI workflow) remains the
// final word.
//
// Two evaluation modes, because the emulator was observed to keep evaluating
// past a refusing `&&` (see the EXPRESSION BUDGET note in firestore.rules):
//   shortCircuit: true   `&&` / `||` stop at the first decisive operand
//   shortCircuit: false  `&&` / `||` evaluate BOTH operands (worst case);
//                        a ternary still evaluates only the chosen branch
//
// Deliberately small: a test aid, never shipped to the browser.

const ERR = Symbol("cel-error")
const err = (why) => ({ [ERR]: why })
const isErr = (v) => v != null && typeof v === "object" && ERR in v

/* -------------------------------------------------------------- lexing */

function tokenize(src) {
  const out = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === "'" || c === '"') {
      let j = i + 1, s = ""
      while (j < src.length && src[j] !== c) { s += src[j]; j++ }
      out.push({ k: "str", v: s }); i = j + 1; continue
    }
    if (/[0-9]/.test(c)) {
      let j = i, s = ""
      while (j < src.length && /[0-9.]/.test(src[j])) { s += src[j]; j++ }
      out.push({ k: "num", v: Number(s) }); i = j; continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i, s = ""
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) { s += src[j]; j++ }
      out.push({ k: "id", v: s }); i = j; continue
    }
    const two = src.slice(i, i + 2)
    if (["&&", "||", "==", "!=", "<=", ">="].includes(two)) { out.push({ k: "op", v: two }); i += 2; continue }
    out.push({ k: "op", v: c }); i++
  }
  return out
}

/* -------------------------------------------------------------- parsing */

function parse(tokens) {
  let p = 0
  const peek = () => tokens[p]
  const eat = (v) => { if (tokens[p] && tokens[p].v === v && tokens[p].k !== "str") { p++; return true } return false }
  const expect = (v) => { if (!eat(v)) throw new Error(`expected ${v} at token ${p}: ${JSON.stringify(tokens[p])}`) }

  function args() {
    const out = []
    if (!eat(")")) { do { out.push(ternary()) } while (eat(",")); expect(")") }
    return out
  }
  function ternary() {
    const cond = or()
    if (eat("?")) { const a = ternary(); expect(":"); const b = ternary(); return { n: "ternary", cond, a, b } }
    return cond
  }
  function or() { let l = and(); while (peek()?.v === "||") { p++; l = { n: "or", l, r: and() } } return l }
  function and() { let l = cmp(); while (peek()?.v === "&&") { p++; l = { n: "and", l, r: cmp() } } return l }
  function cmp() {
    let l = add()
    while (peek() && peek().k !== "str" && ["==", "!=", "in", "is", "<", ">", "<=", ">="].includes(peek().v)) {
      const op = peek().v; p++
      l = { n: "bin", op, l, r: add() }
    }
    return l
  }
  function add() {
    let l = unary()
    while (peek() && peek().k === "op" && (peek().v === "+" || peek().v === "-")) {
      const op = peek().v; p++
      l = { n: "bin", op, l, r: unary() }
    }
    return l
  }
  function unary() {
    if (peek()?.k === "op" && peek().v === "!") { p++; return { n: "not", e: unary() } }
    if (peek()?.k === "op" && peek().v === "-") { p++; return { n: "neg", e: unary() } }
    return postfix()
  }
  function postfix() {
    let e = primary()
    for (;;) {
      if (eat(".")) {
        const name = tokens[p].v; p++
        e = eat("(") ? { n: "call", target: e, name, args: args() } : { n: "field", target: e, name }
      } else if (eat("[")) {
        const idx = ternary(); expect("]")
        e = { n: "index", target: e, idx }
      } else break
    }
    return e
  }
  function primary() {
    if (eat("(")) { const e = ternary(); expect(")"); return e }
    if (eat("[")) {
      const items = []
      if (!eat("]")) { do { items.push(ternary()) } while (eat(",")); expect("]") }
      return { n: "list", items }
    }
    if (eat("{")) {
      const entries = []
      if (!eat("}")) {
        do { const k = ternary(); expect(":"); entries.push([k, ternary()]) } while (eat(","))
        expect("}")
      }
      return { n: "map", entries }
    }
    const tk = tokens[p]; p++
    if (!tk) throw new Error("unexpected end of expression")
    if (tk.k === "str" || tk.k === "num") return { n: "lit", v: tk.v }
    if (tk.k === "id") {
      if (eat("(")) return { n: "fn", name: tk.v, args: args() }
      if (tk.v === "true") return { n: "lit", v: true }
      if (tk.v === "false") return { n: "lit", v: false }
      if (tk.v === "null") return { n: "lit", v: null }
      return { n: "var", name: tk.v }
    }
    throw new Error(`unexpected token ${JSON.stringify(tk)}`)
  }
  const ast = ternary()
  if (p !== tokens.length) throw new Error(`trailing tokens at ${p}: ${JSON.stringify(tokens.slice(p, p + 5))}`)
  return ast
}

/**
 * `/databases/$(database)/documents/users/$(op.userId)` → `__path('users', (op.userId))`.
 * Balanced on parentheses, so `$(assigneeProfile().authUid)` survives.
 */
function rewritePaths(src) {
  const MARK = "/databases/$(database)/documents/"
  let out = "", i = 0
  for (;;) {
    const at = src.indexOf(MARK, i)
    if (at === -1) { out += src.slice(i); break }
    out += src.slice(i, at)
    let j = at + MARK.length
    const parts = []
    let lit = ""
    while (j < src.length) {
      if (src.startsWith("$(", j)) {
        if (lit) { parts.push(`'${lit}'`); lit = "" }
        let depth = 1, k = j + 2
        while (k < src.length && depth > 0) { if (src[k] === "(") depth++; else if (src[k] === ")") depth--; k++ }
        parts.push(`(${src.slice(j + 2, k - 1)})`)
        j = k
      } else if (/[A-Za-z0-9_\/]/.test(src[j])) { lit += src[j]; j++ }
      else break
    }
    if (lit) parts.push(`'${lit}'`)
    out += `__path(${parts.join(", ")})`
    i = j
  }
  return out
}

/* ---------------------------------------------------- loading the rules */

function stripComments(src) {
  let out = "", i = 0, inStr = null
  while (i < src.length) {
    const c = src[i]
    if (inStr) { out += c; if (c === inStr) inStr = null; i++; continue }
    if (c === "'" || c === '"') { inStr = c; out += c; i++; continue }
    if (src.startsWith("//", i)) { while (i < src.length && src[i] !== "\n") i++; continue }
    if (src.startsWith("/*", i)) { const e = src.indexOf("*/", i + 2); i = e === -1 ? src.length : e + 2; continue }
    out += c; i++
  }
  return out
}

/**
 * Returns { functions: [{name, params, scope, ast}], allows: [{ops, scope, vars, ast}] }.
 * `scope` is the list of match patterns enclosing the declaration.
 */
export function loadRules(rulesText) {
  const src = stripComments(rulesText)
  const functions = []
  const allows = []
  const stack = [] // { kind: 'match'|'block', pattern }
  let i = 0
  const scope = () => stack.filter((s) => s.kind === "match").map((s) => s.pattern)
  const readUntil = (ch) => { const e = src.indexOf(ch, i); const s = src.slice(i, e); i = e + 1; return s }
  /** Reads an expression ending at the `;` that closes it (outside brackets/strings). */
  const readExpr = () => {
    let depth = 0, inStr = null, s = ""
    for (; i < src.length; i++) {
      const c = src[i]
      if (inStr) { s += c; if (c === inStr) inStr = null; continue }
      if (c === "'" || c === '"') { inStr = c; s += c; continue }
      if ("([{".includes(c)) depth++
      if (")]}".includes(c)) depth--
      if (c === ";" && depth === 0) { i++; return s }
      s += c
    }
    throw new Error("unterminated expression")
  }
  while (i < src.length) {
    if (/\s/.test(src[i])) { i++; continue }
    if (src.startsWith("rules_version", i)) { readUntil(";"); continue }
    if (src.startsWith("service ", i)) { readUntil("{"); stack.push({ kind: "block" }); continue }
    if (src.startsWith("match ", i)) {
      i += 6
      // The block opens at the first "{" preceded by whitespace; "{var}"
      // segments of the pattern are glued to a "/".
      const open = src.slice(i).search(/\s\{/)
      const pattern = src.slice(i, i + open).trim()
      i = i + open + 2
      stack.push({ kind: "match", pattern })
      continue
    }
    if (src.startsWith("function ", i)) {
      i += 9
      const name = readUntil("(").trim()
      const params = readUntil(")").split(",").map((x) => x.trim()).filter(Boolean)
      readUntil("{")
      const ret = src.indexOf("return", i)
      i = ret + 6
      const expr = readExpr()
      readUntil("}")
      functions.push({ name, params, scope: scope(), ast: parse(tokenize(rewritePaths(expr))) })
      continue
    }
    if (src.startsWith("allow ", i)) {
      i += 6
      const ops = readUntil(":").split(",").map((x) => x.trim())
      while (/\s/.test(src[i])) i++
      if (!src.startsWith("if", i)) throw new Error("expected if")
      i += 2
      const expr = readExpr()
      allows.push({ ops, scope: scope(), ast: parse(tokenize(rewritePaths(expr))) })
      continue
    }
    if (src[i] === "}") { stack.pop(); i++; continue }
    throw new Error(`unexpected rules text near: ${src.slice(i, i + 40)}`)
  }
  return { functions, allows }
}

/* ---------------------------------------------------------- evaluation */

const TS = Symbol("timestamp")
/** A server timestamp sentinel (request.time). */
export const serverTime = { [TS]: true }

const isMap = (v) => v != null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Set) && !isErr(v) && !(TS in v)

function eq(a, b) {
  if (a === b) return true
  if (a instanceof Set && b instanceof Set) return a.size === b.size && [...a].every((x) => b.has(x))
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, k) => eq(x, b[k]))
  if (isMap(a) && isMap(b)) {
    const ka = Object.keys(a), kb = Object.keys(b)
    return ka.length === kb.length && ka.every((k) => k in b && eq(a[k], b[k]))
  }
  if (a != null && b != null && typeof a === "object" && typeof b === "object" && TS in a && TS in b) return true
  return false
}

/** A "/"-joined document path → its data, from a {path: data} store. */
function lookup(store, path) {
  return Object.prototype.hasOwnProperty.call(store, path) ? store[path] : undefined
}

/**
 * Evaluates the `allow <op>` conditions that apply to `path` (OR-ed, like
 * Firestore) and returns { allowed, expressions, docAccess }.
 *
 *   rules    — loadRules(text)
 *   op       — 'get' | 'list' | 'create' | 'update' | 'delete'
 *   path     — e.g. 'workspaces/ws-A'
 *   before   — {path: data} store as it is before the batch
 *   after    — {path: data} store after the WHOLE batch (for getAfter)
 *   auth     — request.auth (null for unauthenticated)
 *   shortCircuit — see header
 */
export function evaluateRequest(rules, { op, path, before, after, auth, shortCircuit = true, profile = null }) {
  const segs = path.split("/")
  // Find every allow whose scope matches the path.
  const candidates = rules.allows.filter((a) => {
    if (!a.ops.includes(op) && !(a.ops.includes("write") && ["create", "update", "delete"].includes(op))
        && !(a.ops.includes("read") && ["get", "list"].includes(op))) return false
    return matchScope(a.scope, segs) !== null
  })
  let expressions = 0
  const access = new Set()
  let allowed = false
  for (const a of candidates) {
    const vars = matchScope(a.scope, segs)
    const resourceData = lookup(before, path)
    const requestData = lookup(after, path)
    const env = {
      database: "(default)",
      ...vars,
      request: {
        auth,
        resource: requestData === undefined ? null : { data: requestData },
        time: serverTime,
      },
      resource: resourceData === undefined ? null : { data: resourceData },
    }
    const ctx = {
      rules, scope: a.scope, shortCircuit, before, after, access, profile,
      count: () => { expressions++ },
      counted: () => expressions,
    }
    const v = evalNode(a.ast, env, ctx)
    if (v === true) { allowed = true; if (shortCircuit) break }
  }
  return { allowed, expressions, docAccess: access.size, profile }
}

/** Binds `{var}` / `{var=**}` segments of the enclosing match patterns. */
function matchScope(scope, segs) {
  const pats = scope.flatMap((p) => p.split("/").filter(Boolean))
  // The outermost "/databases/{database}/documents" is not part of a doc path.
  const k = pats.indexOf("documents")
  const own = k === -1 ? pats : pats.slice(k + 1)
  if (own.length !== segs.length) return null
  const vars = {}
  for (let i = 0; i < own.length; i++) {
    const m = /^\{(\w+)(=\*\*)?\}$/.exec(own[i])
    if (m) vars[m[1]] = segs[i]
    else if (own[i] !== segs[i]) return null
  }
  return vars
}

function resolveFunction(ctx, name) {
  // Innermost scope wins: the longest scope that is a prefix of the caller's.
  let best = null
  for (const f of ctx.rules.functions) {
    if (f.name !== name) continue
    if (f.scope.length > ctx.scope.length) continue
    if (!f.scope.every((s, i) => ctx.scope[i] === s)) continue
    if (!best || f.scope.length > best.scope.length) best = f
  }
  return best
}

function evalNode(node, env, ctx) {
  ctx.count()
  const ev = (n) => evalNode(n, env, ctx)
  switch (node.n) {
    case "lit": return node.v
    case "list": { const xs = node.items.map(ev); return xs.find(isErr) ?? xs }
    case "map": {
      const out = {}
      for (const [k, v] of node.entries) { const kv = ev(k), vv = ev(v); if (isErr(kv)) return kv; if (isErr(vv)) return vv; out[kv] = vv }
      return out
    }
    case "var":
      if (Object.prototype.hasOwnProperty.call(env, node.name)) return env[node.name]
      return err(`unknown variable ${node.name}`)
    case "not": { const v = ev(node.e); return typeof v === "boolean" ? !v : err("! on non-bool") }
    case "neg": { const v = ev(node.e); return typeof v === "number" ? -v : err("- on non-number") }
    case "and": case "or": {
      const isAnd = node.n === "and"
      const l = ev(node.l)
      if (ctx.shortCircuit && l === !isAnd) return l
      const r = ev(node.r)
      // CEL: commutative with respect to errors.
      if (l === !isAnd || r === !isAnd) return !isAnd
      if (isErr(l)) return l
      if (isErr(r)) return r
      if (typeof l !== "boolean" || typeof r !== "boolean") return err("logic on non-bool")
      return isAnd ? l && r : l || r
    }
    case "ternary": {
      const c = ev(node.cond)
      if (c === true) return ev(node.a)
      if (c === false) return ev(node.b)
      return isErr(c) ? c : err("ternary on non-bool")
    }
    case "field": {
      const t = ev(node.target)
      if (isErr(t)) return t
      if (!isMap(t) || !(node.name in t)) return err(`no field ${node.name}`)
      return t[node.name]
    }
    case "index": {
      const t = ev(node.target), k = ev(node.idx)
      if (isErr(t)) return t
      if (isErr(k)) return k
      if (Array.isArray(t)) return typeof k === "number" && k >= 0 && k < t.length ? t[k] : err("index out of range")
      if (isMap(t)) return k in t ? t[k] : err(`no key ${k}`)
      return err("index on non-container")
    }
    case "bin": return binary(node, env, ctx, ev)
    case "fn": return callFunction(node, env, ctx, ev)
    case "call": return callMethod(node, ev)
    default: return err(`unknown node ${node.n}`)
  }
}

function binary(node, env, ctx, ev) {
  const l = ev(node.l)
  if (node.op === "is") {
    if (isErr(l)) return l
    const type = node.r.name
    ctx.count() // the type literal
    switch (type) {
      case "string": return typeof l === "string"
      case "bool": return typeof l === "boolean"
      case "number": case "int": case "float": return typeof l === "number"
      case "list": return Array.isArray(l)
      case "map": return isMap(l)
      case "timestamp": return l != null && typeof l === "object" && TS in l
      default: return err(`unknown type ${type}`)
    }
  }
  const r = ev(node.r)
  if (isErr(l)) return l
  if (isErr(r)) return r
  switch (node.op) {
    case "==": return eq(l, r)
    case "!=": return !eq(l, r)
    case "in":
      if (Array.isArray(r)) return r.some((x) => eq(x, l))
      if (r instanceof Set) return r.has(l)
      if (isMap(r)) return Object.prototype.hasOwnProperty.call(r, l)
      return err("in on non-container")
    case "<": return l < r
    case ">": return l > r
    case "<=": return l <= r
    case ">=": return l >= r
    case "+": return Array.isArray(l) && Array.isArray(r) ? [...l, ...r] : l + r
    case "-": return l - r
    default: return err(`unknown operator ${node.op}`)
  }
}

function callFunction(node, env, ctx, ev) {
  const args = node.args.map(ev)
  switch (node.name) {
    case "__path": {
      const e = args.find(isErr)
      if (e) return e
      return args.map(String).join("/").replace(/\/+/g, "/").replace(/^\//, "")
    }
    case "exists": case "existsAfter": case "get": case "getAfter": {
      const p = args[0]
      if (isErr(p)) return p
      const store = node.name.endsWith("After") ? ctx.after : ctx.before
      ctx.access.add(`${node.name.endsWith("After") ? "after" : "before"}:${p}`)
      const data = lookup(store, p)
      if (node.name.startsWith("exists")) return data !== undefined
      return data === undefined ? err(`no document ${p}`) : { data, id: p.split("/").pop() }
    }
  }
  const f = resolveFunction(ctx, node.name)
  if (!f) return err(`unknown function ${node.name}`)
  const local = { ...env }
  f.params.forEach((pn, k) => { local[pn] = args[k] })
  if (!ctx.profile) return evalNode(f.ast, local, ctx)
  const start = ctx.counted()
  const out = evalNode(f.ast, local, ctx)
  const p = (ctx.profile[node.name] ??= { calls: 0, expressions: 0 })
  p.calls++
  p.expressions += ctx.counted() - start
  return out
}

function callMethod(node, ev) {
  const t = ev(node.target)
  const args = node.args.map(ev)
  if (isErr(t)) return t
  const bad = args.find(isErr)
  if (bad) return bad
  const asArr = (v) => (v instanceof Set ? [...v] : v)
  switch (node.name) {
    case "size":
      if (typeof t === "string" || Array.isArray(t)) return t.length
      if (t instanceof Set) return t.size
      if (isMap(t)) return Object.keys(t).length
      return err("size on wrong type")
    case "keys": return isMap(t) ? Object.keys(t) : err("keys on non-map")
    case "values": return isMap(t) ? Object.values(t) : err("values on non-map")
    case "get":
      if (!isMap(t)) return err("get on non-map")
      return Object.prototype.hasOwnProperty.call(t, args[0]) ? t[args[0]] : args[1]
    case "hasAll": return asArr(args[0]).every((x) => asArr(t).some((y) => eq(x, y)))
    case "hasAny": return asArr(args[0]).some((x) => asArr(t).some((y) => eq(x, y)))
    case "hasOnly": return asArr(t).every((x) => asArr(args[0]).some((y) => eq(x, y)))
    case "toSet": return new Set(asArr(t))
    case "difference": return new Set([...t].filter((x) => !args[0].has(x)))
    case "union": return new Set([...t, ...args[0]])
    case "concat": return [...t, ...args[0]]
    case "removeAll": return Array.isArray(t) ? t.filter((x) => !asArr(args[0]).some((y) => eq(x, y))) : err("removeAll on non-list")
    case "lower": return String(t).toLowerCase()
    case "upper": return String(t).toUpperCase()
    case "trim": return String(t).trim()
    case "matches": return new RegExp(`^(?:${args[0]})$`).test(t)
    case "diff": {
      const a = t, b = args[0]
      const keys = new Set([...Object.keys(a), ...Object.keys(b)])
      const changed = [...keys].filter((k) => !(k in a) || !(k in b) || !eq(a[k], b[k]))
      return { __diff: true, affected: new Set(changed) }
    }
    case "affectedKeys": return t.__diff ? t.affected : err("affectedKeys on non-diff")
    default: throw new Error(`rules-engine: method ${node.name}() is not implemented`)
  }
}

/**
 * Evaluates every write of a batch / transaction the way Firestore does: each
 * write is checked against the state BEFORE the batch (get/exists) and the
 * state AFTER the whole batch (getAfter/existsAfter).
 *
 *   writes — [{ path, op: 'update'|'set'|'create'|'delete', data }]
 *            `update` merges `data` into the existing document (top level),
 *            a value of `undefined` deletes that field.
 *
 * Returns { allowed, expressions, docAccess, perWrite: [...] }.
 */
export function evaluateBatch(rules, { before, writes, auth, shortCircuit = true, profile = false }) {
  const after = structuredCloneStore(before)
  const ops = []
  for (const w of writes) {
    const existed = after[w.path] !== undefined
    if (w.op === "delete") { delete after[w.path]; ops.push({ path: w.path, op: "delete" }); continue }
    if (w.op === "update") {
      if (!existed) throw new Error(`update of missing ${w.path}`)
      const next = { ...after[w.path] }
      for (const [k, v] of Object.entries(w.data)) { if (v === undefined) delete next[k]; else next[k] = v }
      after[w.path] = next
      ops.push({ path: w.path, op: "update" })
    } else {
      after[w.path] = { ...w.data }
      ops.push({ path: w.path, op: existed ? "update" : "create" })
    }
  }
  const perWrite = ops.map((o) => ({ path: o.path, op: o.op, ...evaluateRequest(rules, { ...o, before, after, auth, shortCircuit, profile: profile ? {} : null }) }))
  return {
    allowed: perWrite.every((w) => w.allowed),
    expressions: perWrite.reduce((n, w) => n + w.expressions, 0),
    maxPerWrite: Math.max(...perWrite.map((w) => w.expressions)),
    perWrite,
    after,
  }
}

function structuredCloneStore(store) {
  const out = {}
  for (const [k, v] of Object.entries(store)) out[k] = v
  return out
}
