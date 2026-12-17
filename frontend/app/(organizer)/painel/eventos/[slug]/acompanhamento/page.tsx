"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api, ApiError } from "@/lib/api";
import { useEventAccess } from "@/lib/use-event-access";
import { useMe } from "@/lib/use-me";

type Count = { label: string; people: number };
type Stats = {
  capacity: number;
  registration_limit: number;
  registered: number;
  present: number;
  cancelled: number;
  orders: number;
  priority: number;
  by_age: Count[];
  by_day: Count[];
  by_source: Count[];
  waitlist: Count[];
  emails_not_sent: number;
};
type Broadcast = {
  id: number;
  kind: "confirm" | "tomorrow" | "tickets";
  status: "running" | "done";
  requested_by: string;
  total: number;
  sent: number;
  failed: number;
  created_at: string;
  finished_at: string | null;
};
type WaitRow = {
  id: string;
  position: number | null;
  name: string;
  email: string;
  phone: string | null;
  quantity: number;
  status: "waiting" | "notified" | "registered" | "expired" | "left";
  created_at: string;
  hold_until: string | null;
};

const REMINDERS = [
  {
    kind: "confirm" as const,
    title: "Faltam poucos dias",
    when: "Sugestão: poucos dias antes (quinta, 17/12)",
    text: "Lembra a data, reenvia os ingressos e pede para quem não puder ir cancelar — a vaga vai para a lista de espera.",
  },
  {
    kind: "tomorrow" as const,
    title: "É amanhã!",
    when: "Sugestão: na véspera (sexta, 18/12)",
    text: "Horário, endereço, “chegue cedo” e os QR Codes de novo, para usar mesmo sem internet na porta.",
  },
  {
    kind: "tickets" as const,
    title: "Reenviar ingressos",
    when: "Quando precisar",
    text: "Manda de novo o e-mail do ingresso, com os QR Codes e o link “Meus ingressos”, para todas as inscrições ativas. Use depois de corrigir o endereço dos e-mails.",
  },
];

const hm = (iso: string) =>
  `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}`;

function Tile({
  label,
  value,
  hint,
}: {
  label: string;
  value: number | string;
  hint?: string;
}) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="text-3xl font-bold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function CountTable({ title, rows }: { title: string; rows: Count[] }) {
  return (
    <Card className="space-y-2 p-4 sm:p-5">
      <h3 className="font-semibold">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">Sem dados ainda.</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.label}
                className="border-b border-border last:border-0"
              >
                <td className="py-1.5">{r.label}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">
                  {r.people}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export default function FollowUpPage({ params }: { params: { slug: string } }) {
  const me = useMe();
  const base = `/org/events/${params.slug}`;
  const [stats, setStats] = useState<Stats | null>(null);
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [recipients, setRecipients] = useState<number | null>(null);
  const [queue, setQueue] = useState<WaitRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const access = useEventAccess(params.slug, !!me);
  const canEdit = access?.permissions.send_messages ?? false;

  const load = useCallback(async () => {
    try {
      const [s, b, r, q] = await Promise.all([
        api<Stats>(`${base}/stats`),
        api<Broadcast[]>(`${base}/broadcasts`),
        api<{ recipients: number }>(`${base}/broadcasts/recipients`),
        api<WaitRow[]>(`${base}/waitlist`),
      ]);
      setStats(s);
      setBroadcasts(b);
      setRecipients(r.recipients);
      setQueue(q);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sem conexão.");
    }
  }, [base]);

  const running = broadcasts.some((b) => b.status === "running");
  useEffect(() => {
    if (!me) return;
    load();
    const timer = setInterval(load, running ? 2000 : 30000);
    return () => clearInterval(timer);
  }, [me, load, running]);

  async function send(kind: Broadcast["kind"], title: string) {
    const last = broadcasts.find((b) => b.kind === kind);
    const warning = last
      ? ` Atenção: “${title}” já foi enviado em ${hm(last.created_at)}.`
      : "";
    if (
      !window.confirm(
        `Enviar “${title}” para ${recipients} inscrições agora?${warning}`,
      )
    )
      return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`${base}/broadcasts`, {
        method: "POST",
        body: JSON.stringify({ kind }),
      });
      setNotice("Envio iniciado. Acompanhe o progresso abaixo.");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sem conexão.");
    } finally {
      setBusy(false);
    }
  }

  if (!me || !stats) {
    return (
      <main className="grid min-h-dvh place-items-center px-4 text-center text-muted">
        {error ?? "Carregando…"}
      </main>
    );
  }

  const waiting = queue.filter(
    (q) => q.status === "waiting" || q.status === "notified",
  );

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-6 md:py-10">
      <div>
        <Link href="/painel" className="text-sm font-semibold text-primary">
          ← Painel
        </Link>
        <h1 className="mt-2 text-3xl font-normal leading-tight text-strong">
          Acompanhamento · CANTEMOS 2026
        </h1>
        <p className="text-sm text-muted">
          Atualiza sozinho a cada 30 segundos.
        </p>
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-xl bg-success/10 px-4 py-3 text-sm text-success"
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger"
        >
          {error}
        </p>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-title font-semibold text-strong">Números</h2>
          <Link
            href={`/painel/eventos/${params.slug}/inscritos`}
            className="text-sm font-semibold text-primary"
          >
            Ver quem se inscreveu →
          </Link>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile
            label="Pessoas inscritas"
            value={stats.registered}
            hint={`de ${stats.registration_limit} aceitas · ${stats.capacity} lugares`}
          />
          <Tile
            label="Inscrições (famílias)"
            value={stats.orders}
            hint={`${stats.cancelled} ${stats.cancelled === 1 ? "pessoa cancelou" : "pessoas cancelaram"}`}
          />
          <Tile label="Presentes" value={stats.present} />
          <Tile label="Atendimento prioritário" value={stats.priority} />
        </div>
        {stats.emails_not_sent > 0 && (
          <p
            role="alert"
            className="rounded-xl bg-line/[0.08] px-4 py-3 text-sm"
          >
            {stats.emails_not_sent}{" "}
            {stats.emails_not_sent === 1
              ? "inscrição não recebeu"
              : "inscrições não receberam"}{" "}
            o e-mail do ingresso (falha no envio). Os lembretes abaixo reenviam
            os QR Codes.
          </p>
        )}
        <div className="grid gap-3 md:grid-cols-3">
          <CountTable
            title="Pessoas inscritas por dia (com canceladas)"
            rows={stats.by_day}
          />
          <CountTable title="Origem (links ?origem=)" rows={stats.by_source} />
          <CountTable title="Faixa etária" rows={stats.by_age} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-title font-semibold text-strong">
          Lembretes por e-mail
        </h2>
        <p className="text-sm text-muted">
          Vão para as {recipients ?? "…"} inscrições ativas, com os QR Codes. O
          envio acontece aos poucos (cerca de 1 por segundo) para respeitar o
          limite do Gmail.
        </p>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {REMINDERS.map((r) => (
            <Card key={r.kind} className="flex flex-col gap-3">
              <div>
                <p className="eyebrow">{r.when}</p>
                <h3 className="text-lg font-bold">{r.title}</h3>
                <p className="text-sm text-muted">{r.text}</p>
              </div>
              {canEdit && (
                <Button
                  className="mt-auto"
                  loading={busy}
                  disabled={running || !recipients}
                  onClick={() => send(r.kind, r.title)}
                >
                  Enviar agora
                </Button>
              )}
            </Card>
          ))}
        </div>
        {broadcasts.length > 0 && (
          <Card className="p-4 sm:p-5">
            <h3 className="mb-2 font-semibold">Envios</h3>
            <ul className="divide-y divide-border text-sm">
              {broadcasts.map((b) => (
                <li
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span>
                    <strong>
                      {REMINDERS.find((r) => r.kind === b.kind)?.title}
                    </strong>{" "}
                    · {hm(b.created_at)} por {b.requested_by}
                  </span>
                  <span
                    className={
                      b.status === "running" ? "font-semibold text-primary" : ""
                    }
                  >
                    {b.status === "running" ? "Enviando… " : "Concluído · "}
                    {b.sent}/{b.total}
                    {b.failed > 0 && (
                      <span className="text-danger"> · {b.failed} falhas</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-title font-semibold text-strong">
          Lista de espera ({waiting.length})
        </h2>
        <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted">
            {waiting.length === 0
              ? "Ninguém na lista de espera."
              : `${waiting.filter((q) => q.status === "waiting").length} na fila e ${waiting.filter((q) => q.status === "notified").length} com vaga guardada.`}{" "}
            Para chamar, incluir ou remover pessoas, use o menu da lista de
            espera.
          </p>
          <Link
            href={`/painel/eventos/${params.slug}/lista-de-espera`}
            className="inline-flex min-h-touch shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-border bg-line/[0.03] px-5 text-sm font-semibold hover:bg-line/[0.07]"
          >
            Abrir lista de espera
          </Link>
        </Card>
      </section>
    </main>
  );
}
