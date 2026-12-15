import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Planes · Royal Sales IA",
  description:
    "Planes de Royal Sales IA: iniciación $800, plan Base $297/mes y plan Premium $397/mes.",
};

const INSTAGRAM_URL = "https://www.instagram.com/royalsalesia/";

const PLANS = [
  {
    name: "Iniciación",
    price: "$800",
    period: "",
    tagline: "Puesta en marcha de tu espacio en Royal Sales IA.",
    features: [
      "Configuración inicial de tu espacio",
      "Alta y configuración de tu cuenta",
      "Puesta en marcha de la plataforma",
      "Acompañamiento en el arranque",
    ],
    featured: false,
    cta: "Quiero empezar",
  },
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

export default function HomePage() {
  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/royal-sales-icon.png" alt="Royal Sales IA" className="h-10 w-10 rounded-full" />
          <span className="text-lg font-bold tracking-tight">Royal Sales IA</span>
        </div>
        <nav className="flex items-center gap-3 text-sm font-medium">
          <a href="#planes" className="hidden hover:text-primary sm:inline">
            Planes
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

      <section className="mx-auto w-full max-w-6xl px-6 pb-16 pt-10 text-center sm:pt-16">
        <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">
          Marketing &amp; Sales OS
        </p>
        <h1 className="mx-auto mt-4 max-w-3xl text-4xl font-extrabold tracking-tight sm:text-6xl">
          Vende más con inteligencia artificial
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-base text-muted-foreground sm:text-lg">
          Royal Sales IA reúne tu CRM, tus campañas, tu contenido y tus automatizaciones en un
          solo centro de mando.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <a
            href="#planes"
            className="rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground transition hover:opacity-90"
          >
            Ver planes
          </a>
          <a
            href={INSTAGRAM_URL}
            target="_blank"
            rel="noreferrer"
            className="rounded-full border border-border px-6 py-3 font-semibold transition hover:border-primary hover:text-primary"
          >
            @royalsalesia en Instagram
          </a>
        </div>
      </section>

      <section id="planes" className="mx-auto w-full max-w-6xl scroll-mt-10 px-6 pb-20">
        <h2 className="text-center text-3xl font-extrabold tracking-tight sm:text-4xl">
          Nuestros planes
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-center text-muted-foreground">
          Iniciación de $800 y planes mensuales desde $297/mes. Elige el que mejor se adapta a tu
          negocio y empieza hoy.
        </p>
        <div className="mt-10 grid gap-6 md:grid-cols-3">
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
