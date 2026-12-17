import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui/card";
import { EventHeader } from "@/components/public/event-header";
import { OrganizerFooter } from "@/components/public/organizer-footer";
import { RegistrationForm } from "@/components/public/registration-form";
import { ResendForm } from "@/components/public/resend-form";
import { WaitlistForm } from "@/components/public/waitlist-form";
import { formatEventDate, formatEventDateTime, formatTime } from "@/lib/format";
import { fetchPublicEvent } from "@/lib/server-api";

type Props = { params: { slug: string }; searchParams: { lista?: string } };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const event = await fetchPublicEvent(params.slug);
  if (!event) return { title: "Evento" };
  const description = `${formatEventDateTime(event.starts_at)}${
    event.venue_name ? ` · ${event.venue_name}` : ""
  } · Entrada gratuita mediante inscrição.`;
  return {
    title: event.title,
    description,
    openGraph: {
      title: event.title,
      description,
      type: "website",
      locale: "pt_BR",
    },
  };
}

function StatusCard({ title, text }: { title: string; text: string }) {
  return (
    <Card className="space-y-1 border-primary/35 text-center">
      <p className="text-title font-semibold text-strong">{title}</p>
      <p className="text-muted">{text}</p>
    </Card>
  );
}

export default async function EventPage({ params, searchParams }: Props) {
  const event = await fetchPublicEvent(params.slug, searchParams.lista);
  if (!event) notFound();

  const open = event.status === "open";
  const closed = event.status === "closed";
  const soldOut = open && event.available <= 0;
  // Quem foi chamado da lista de espera se inscreve mesmo com as inscrições encerradas.
  const invitedWhileClosed = closed && event.invite !== null;
  const canWait =
    event.waitlist_enabled && (soldOut || (closed && !event.invite));

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-6 md:py-10">
      <EventHeader event={event} />
      <div className="divider-bronze" aria-hidden />

      {event.description && (
        <p className="whitespace-pre-line text-body">{event.description}</p>
      )}

      <section aria-labelledby="inscricao" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="inscricao"
            className="text-[1.75rem] font-normal leading-tight text-strong"
          >
            Inscrição gratuita
          </h2>
          {open && !soldOut && event.available <= 30 && (
            <p className="rounded-full bg-line/[0.08] px-3 py-1 text-sm font-semibold">
              Últimas {event.available} vagas
            </p>
          )}
        </div>

        {event.status === "published" && (
          <StatusCard
            title="As inscrições abrem em breve"
            text="Volte a esta página na data de abertura. Os lugares são limitados."
          />
        )}
        {event.status === "finished" && (
          <StatusCard
            title="Inscrições encerradas"
            text="Obrigado pelo interesse!"
          />
        )}
        {closed && !event.invite && (
          <StatusCard
            title="Inscrições encerradas"
            text={
              event.waitlist_enabled
                ? "Obrigado pelo interesse! Se abrir alguma vaga, você pode entrar na lista de espera e ser avisado por e-mail."
                : "Obrigado pelo interesse!"
            }
          />
        )}
        {event.invite && (open || closed) && (
          <div
            role="status"
            className="rounded-2xl bg-success/10 p-4 text-success"
          >
            <p className="text-lg font-bold">
              Abriu vaga para você, {event.invite.name.split(" ")[0]}!
            </p>
            <p>
              Guardamos {event.invite.quantity}{" "}
              {event.invite.quantity === 1 ? "lugar" : "lugares"} até{" "}
              {formatEventDate(event.invite.hold_until).toLowerCase()} às{" "}
              {formatTime(event.invite.hold_until)}. Faça a inscrição abaixo.
            </p>
          </div>
        )}
        {searchParams.lista && !event.invite && (open || closed) && (
          <StatusCard
            title="Este link da lista de espera expirou"
            text="O prazo de 24 horas passou ou a vaga já foi usada. Se ainda houver vagas, a inscrição está abaixo."
          />
        )}
        {soldOut && (
          <StatusCard
            title="Inscrições esgotadas"
            text={
              event.waitlist_enabled
                ? "Todas as vagas foram preenchidas. Entre na lista de espera para ser avisado se alguém cancelar."
                : "Todas as vagas foram preenchidas."
            }
          />
        )}
        {canWait && <WaitlistForm event={event} />}
        {(invitedWhileClosed || (open && !soldOut)) && (
          <RegistrationForm
            event={event}
            waitlistToken={event.invite ? searchParams.lista : undefined}
          />
        )}

        <ResendForm slug={event.slug} />
      </section>

      <OrganizerFooter
        name={event.organization_name}
        logoUrl={event.organization_logo_url}
      />
    </main>
  );
}
