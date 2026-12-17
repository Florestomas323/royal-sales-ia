import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Planes · Royal Sales IA",
  description:
    "Planes de Royal Sales IA: iniciación con página web profesional y primer mes incluido, plan Base $297/mes y plan Premium $397/mes.",
};

const INSTAGRAM_URL = "https://www.instagram.com/royalsalesia/";

const PLANS = [
  {
    name: "Base",
    price: "$297",
    period: "/mes",
    tagline: "Para empezar a vender con IA.",
    features: [
      "Centro de mando de marketing y ventas",
      "CRM y gestión de prospectos",
      "Contenido con inteligencia artificial",
      "Calendario de publicaciones",
    ],
    featured: false,
    cta: "Quiero el plan Base",
  },
  {
    name: "Premium",
    price: "$397",
    period: "/mes",
    tagline: "La experiencia completa de Royal Sales IA.",
    features: [
      "Todo lo del plan Base",
      "Campañas y automatizaciones",
      "Bandeja de entrada unificada",
      "Reportes y analítica de resultados",
      "Agentes de IA para ventas y seguimiento",
    ],
    featured: true,
    cta: "Quiero el plan Premium",
  },
];

const COMPARISON: { label: string; base: boolean; premium: boolean }[] = [
  { label: "Centro de mando de marketing y ventas", base: true, premium: true },
  { label: "CRM y gestión de prospectos", base: true, premium: true },
  { label: "Contenido con inteligencia artificial", base: true, premium: true },
  { label: "Calendario de publicaciones", base: true, premium: true },
  { label: "Campañas y automatizaciones", base: false, premium: true },
  { label: "Bandeja de entrada unificada", base: false, premium: true },
  { label: "Reportes y analítica de resultados", base: false, premium: true },
  { label: "Agentes de IA para ventas y seguimiento", base: false, premium: true },
];

const STEPS = [
  {
    title: "Escríbenos por Instagram",
    body: "Cuéntanos de tu negocio en @royalsalesia y te ayudamos a elegir entre el plan Base y el plan Premium.",
  },
  {
    title: "Iniciación",
    body: "Incluye tu página web profesional, la configuración de tu espacio y tu primer mes: conectamos tus canales y dejamos tu sistema listo para vender.",
  },
  {
    title: "Tu plan mensual",
    body: "Base por $297/mes o Premium por $397/mes. Entras a tu centro de mando y empiezas a vender con IA.",
  },
];

const FAQS = [
  {
    q: "¿Qué incluye la iniciación?",
    a: "La iniciación de $800 ya incluye tu página web profesional, la configuración de tu espacio y tu primer mes. Después continúas con Base o Premium según el nivel de apoyo que necesites.",
  },
  {
    q: "¿Qué plan me conviene, Base o Premium?",
    a: "Base es ideal para empezar con tu CRM, contenido y calendario. Premium suma campañas, automatizaciones, bandeja unificada, reportes y agentes de IA para crecer más rápido.",
  },
  {
    q: "¿Cómo empiezo?",
    a: "Escríbenos por Instagram a @royalsalesia con el plan que quieres y te guiamos en la iniciación y el acceso a tu espacio.",
  },
  {
    q: "Ya tengo cuenta, ¿dónde entro?",
    a: "Inicia sesión desde el botón “Iniciar sesión” y entrarás directo a tu centro de mando.",
  },
];

function Mark({ included }: { included: boolean }) {
  return included ? (
    <span aria-label="Incluido" className="font-bold text-primary">
      ✓
    </span>
  ) : (
    <span aria-label="No incluido" className="text-muted-foreground">
      —
    </span>
  );
}

export default function HomePage() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/royal-sales-icon.png" alt="Royal Sales IA" className="h-10 w-10 rounded-full" />
          <span className="text-lg font-bold tracking-tight">Royal Sales IA</span>
        </div>
        <nav className="flex items-center gap-4 text-sm font-medium">
          <a href="#planes" className="hidden hover:text-primary sm:inline">
            Planes
          </a>
          <a href="#comparativa" className="hidden hover:text-primary md:inline">
            Comparativa
          </a>
          <a href="#preguntas" className="hidden hover:text-primary md:inline">
            Preguntas
          </a>
          <a
            href={INSTAGRAM_URL}
            target="_blank"
            rel="noreferrer"
            className="hidden hover:text-primary sm:inline"
          >
            Instagram
          </a>
          <Link
            href="/login"
            className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:opacity-90"
          >
            Iniciar sesión
          </Link>
        </nav>
      </header>

      <section className="bg-gradient-to-br from-blue-800 via-blue-600 to-indigo-600 text-white">
        <div className="mx-auto w-full max-w-6xl px-6 py-16 text-center sm:py-20">
          <p className="text-sm font-semibold uppercase tracking-[0.25em] text-blue-100">
            Marketing &amp; Sales OS · Espacio de planes
          </p>
          <h1 className="mx-auto mt-4 max-w-3xl text-4xl font-extrabold tracking-tight sm:text-6xl">
            Vende más con inteligencia artificial
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-base text-blue-50 sm:text-lg">
            Royal Sales IA reúne tu CRM, tus campañas, tu contenido y tus automatizaciones en un
            solo centro de mando. Planes mensuales desde $297/mes. La iniciación incluye tu página web profesional y el primer mes.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href="#planes"
              className="rounded-full bg-white px-6 py-3 font-semibold text-blue-700 transition hover:bg-blue-50"
            >
              Ver planes
            </a>
            <a
              href={INSTAGRAM_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-full border border-white/60 px-6 py-3 font-semibold text-white transition hover:bg-white/10"
            >
              @royalsalesia en Instagram
            </a>
          </div>
        </div>
      </section>

      <section id="planes" className="mx-auto w-full max-w-6xl scroll-mt-10 px-6 py-16 sm:py-20">
        <h2 className="text-center text-3xl font-extrabold tracking-tight sm:text-4xl">
          Nuestros planes
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-center text-muted-foreground">
          Planes mensuales desde $297/mes. La iniciación incluye tu página web profesional y el primer mes. Elige el que mejor se adapta a tu
          negocio y empieza hoy.
        </p>
        <div className="mx-auto mt-10 grid max-w-4xl gap-6 md:grid-cols-2">
          {PLANS.map((plan) => (
            <article
              key={plan.name}
              className={`flex flex-col rounded-3xl border p-8 shadow-sm ${
                plan.featured
                  ? "border-primary bg-primary/5 ring-2 ring-primary"
                  : "border-border bg-card"
              }`}
            >
              {plan.featured ? (
                <span className="mb-4 w-fit rounded-full bg-primary px-3 py-1 text-xs font-bold uppercase tracking-wide text-primary-foreground">
                  Más popular
                </span>
              ) : (
                <span aria-hidden="true" className="mb-4 block h-[26px]" />
              )}
              <h3 className="text-xl font-bold">{plan.name}</h3>
              <p className="mt-1 min-h-10 text-sm text-muted-foreground">{plan.tagline}</p>
              <p className="mt-6 text-5xl font-extrabold tracking-tight">
                {plan.price}
                {plan.period ? (
                  <span className="text-lg font-semibold text-muted-foreground">
                    {plan.period}
                  </span>
                ) : null}
              </p>
              <ul className="mt-6 flex-1 space-y-3 text-sm">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <span aria-hidden="true" className="font-bold text-primary">
                      ✓
                    </span>
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <a
                href={INSTAGRAM_URL}
                target="_blank"
                rel="noreferrer"
                className={`mt-8 rounded-full px-6 py-3 text-center font-semibold transition ${
                  plan.featured
                    ? "bg-primary text-primary-foreground hover:opacity-90"
                    : "border border-border hover:border-primary hover:text-primary"
                }`}
              >
                {plan.cta}
              </a>
            </article>
          ))}
        </div>

        <div className="mx-auto mt-8 max-w-4xl rounded-2xl border border-border bg-card px-6 py-4 text-center text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">Iniciación $800</span> — incluye página web profesional, configuración de tu espacio, puesta en marcha y tu primer mes.{" "}
          <Link href="/login" className="font-semibold text-violet-600 hover:text-violet-500">
            Empezar →
          </Link>
        </div>
      </section>

      <section id="comparativa" className="border-y border-border bg-card/50">
        <div className="mx-auto w-full max-w-4xl scroll-mt-10 px-6 py-16 sm:py-20">
          <h2 className="text-center text-3xl font-extrabold tracking-tight">
            Comparativa de planes
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-center text-muted-foreground">
            Ambos planes se activan con la iniciación, que ya incluye tu primer mes.
          </p>
          <div className="mt-10 overflow-x-auto rounded-3xl border border-border bg-card shadow-sm">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className="px-6 py-4 font-semibold">Incluye</th>
                  <th className="px-6 py-4 text-center font-semibold">
                    Base
                    <span className="block text-base font-extrabold">$297/mes</span>
                  </th>
                  <th className="px-6 py-4 text-center font-semibold">
                    Premium
                    <span className="block text-base font-extrabold text-primary">$397/mes</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON.map((row) => (
                  <tr key={row.label} className="border-b border-border last:border-0">
                    <td className="px-6 py-3">{row.label}</td>
                    <td className="px-6 py-3 text-center">
                      <Mark included={row.base} />
                    </td>
                    <td className="px-6 py-3 text-center">
                      <Mark included={row.premium} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-6 py-16 sm:py-20">
        <h2 className="text-center text-3xl font-extrabold tracking-tight">Cómo empezar</h2>
        <div className="mt-10 grid gap-6 md:grid-cols-3">
          {STEPS.map((step, i) => (
            <article key={step.title} className="rounded-3xl border border-border bg-card p-8 shadow-sm">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-lg font-extrabold text-primary-foreground">
                {i + 1}
              </span>
              <h3 className="mt-4 text-lg font-bold">{step.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{step.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="preguntas" className="mx-auto w-full max-w-3xl scroll-mt-10 px-6 pb-16 sm:pb-20">
        <h2 className="text-center text-3xl font-extrabold tracking-tight">Preguntas frecuentes</h2>
        <div className="mt-10 space-y-4">
          {FAQS.map((faq) => (
            <details key={faq.q} className="rounded-2xl border border-border bg-card px-6 py-4 shadow-sm">
              <summary className="cursor-pointer font-semibold">{faq.q}</summary>
              <p className="mt-2 text-sm text-muted-foreground">{faq.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="bg-gradient-to-br from-blue-800 via-blue-600 to-indigo-600 text-white">
        <div className="mx-auto w-full max-w-4xl px-6 py-16 text-center">
          <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
            Tu espacio de ventas con IA te espera
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-blue-50">
            Iniciación con página web profesional y primer mes incluido · Base $297/mes · Premium $397/mes. Escríbenos y empieza hoy.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href={INSTAGRAM_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-full bg-white px-6 py-3 font-semibold text-blue-700 transition hover:bg-blue-50"
            >
              Hablar por Instagram
            </a>
            <Link
              href="/login"
              className="rounded-full border border-white/60 px-6 py-3 font-semibold text-white transition hover:bg-white/10"
            >
              Iniciar sesión
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-8 text-sm text-muted-foreground">
          <span>Royal Sales IA · royalsalesia.com</span>
          <a
            href={INSTAGRAM_URL}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-foreground hover:text-primary"
          >
            Instagram: @royalsalesia
          </a>
        </div>
      </footer>
    </main>
  );
}
