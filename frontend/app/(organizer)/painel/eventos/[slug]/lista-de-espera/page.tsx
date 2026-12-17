"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { api, apiDownload, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useEventAccess } from "@/lib/use-event-access";
import { useMe } from "@/lib/use-me";

type Status = "waiting" | "notified" | "registered" | "expired" | "left";
type Row = {
  id: string;
  position: number | null;
  name: string;
  email: string;
  phone: string | null;
  quantity: number;
  status: Status;
  created_at: string;
  hold_until: string | null;
};
type Overview = {
  enabled: boolean;
  event_status: "draft" | "published" | "open" | "closed" | "finished";
  free_seats: number;
  hold_hours: number;
  rows: Row[];
};

type Filter = "all" | "waiting" | "notified" | "registered" | "gone";

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "Todas" },
  { key: "waiting", label: "Na fila" },
  { key: "notified", label: "Chamados" },
  { key: "registered", label: "Inscritos" },
  { key: "gone", label: "Não usaram ou saíram" },
];

const STATUS_LABEL: Record<Status, string> = {
  waiting: "Na fila",
  notified: "Chamado",
  registered: "Inscrito",
  expired: "Não usou a vaga",
  left: "Saiu da fila",
};

const EVENT_STATUS_LABEL: Record<Overview["event_status"], string> = {
  draft: "Rascunho",
  published: "Inscrições em breve",
  open: "Inscrições abertas",
  closed: "Inscrições encerradas",
  finished: "Evento finalizado",
};

const hm = (iso: string) =>
  `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}`;

function plain(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function whatsapp(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return `https://wa.me/${digits.length <= 11 ? `55${digits}` : digits}`;
}

function matches(r: Row, filter: Filter) {
  switch (filter) {
    case "gone":
      return r.status === "expired" || r.status === "left";
    case "all":
      return true;
    default:
      return r.status === filter;
  }
}

function StatusPill({ row }: { row: Row }) {
  const tone =
    row.status === "registered"
      ? "bg-success/10 text-success"
      : row.status === "notified"
        ? "bg-primary/15 text-primary"
        : row.status === "waiting"
          ? "bg-line/[0.08] text-soft"
          : "bg-danger/10 text-danger";
  return (
    <span
      className={cn(
        "whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold",
        tone,
      )}
    >
      {STATUS_LABEL[row.status]}
    </span>
  );
}

export default function WaitlistPage({ params }: { params: { slug: string } }) {
  const me = useMe();
  const access = useEventAccess(params.slug, Boolean(me));
  const canEdit = access?.permissions.send_messages ?? false;
  const base = `/org/events/${params.slug}/waitlist`;

  const [data, setData] = useState<Overview | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({
    name: "",
    email: "",
    phone: "",
    quantity: 1,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Overview>(`${base}/overview`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err) =>
        setError(err instanceof ApiError ? err.message : "Sem conexão."),
      );
  }, [base]);

  useEffect(() => {
    if (!me) return;
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [me, load]);

  async function run<T>(
    key: string,
    fn: () => Promise<T>,
    ok: (r: T) => string,
  ) {
    setBusy(key);
    setNotice(null);
    setError(null);
    try {
      const result = await fn();
      if (result && typeof result === "object" && "rows" in result)
        setData(result as unknown as Overview);
      setNotice(ok(result));
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sem conexão.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  function callNext() {
    if (
      !window.confirm(
        "Chamar agora os próximos da fila para as vagas livres? Cada pessoa recebe um e-mail e a vaga fica guardada por 24 horas.",
      )
    )
      return;
    run(
      "next",
      () =>
        api<{ notified: number; free_seats: number }>(`${base}/notify`, {
          method: "POST",
        }),
      (r) =>
        r.notified
          ? `${r.notified} ${r.notified === 1 ? "inscrição chamada" : "inscrições chamadas"} por e-mail.`
          : "Ninguém foi chamado: não há vaga livre para o próximo da fila.",
    ).then(load);
  }

  function callOne(r: Row) {
    const again = r.status === "notified";
    if (
      !window.confirm(
        again
          ? `Renovar a vaga de ${r.name} por mais 24 horas e reenviar o aviso?`
          : `Chamar ${r.name} agora (${r.quantity} ${r.quantity === 1 ? "pessoa" : "pessoas"})? Ela recebe um e-mail e a vaga fica guardada por 24 horas.`,
      )
    )
      return;
    run(
      `call-${r.id}`,
      () => api<Overview>(`${base}/${r.id}/notify`, { method: "POST" }),
      () =>
        again
          ? `Aviso reenviado para ${r.email}.`
          : `${r.name} foi chamado(a). A vaga fica guardada por 24 horas.`,
    );
  }

  function remove(r: Row) {
    if (
      !window.confirm(
        `Tirar ${r.name} da lista de espera?${r.status === "notified" ? " A vaga guardada volta para as inscrições." : ""}`,
      )
    )
      return;
    run(
      `del-${r.id}`,
      () => api<Overview>(`${base}/${r.id}`, { method: "DELETE" }),
      () => `${r.name} saiu da lista de espera.`,
    );
  }

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    const ok = await run(
      "add",
      () =>
        api<Overview>(base, {
          method: "POST",
          body: JSON.stringify({
            name: form.name,
            email: form.email,
            phone: form.phone || null,
            quantity: form.quantity,
          }),
        }),
      () => `${form.name.split(" ")[0]} entrou na lista de espera.`,
    );
    if (ok) {
      setForm({ name: "", email: "", phone: "", quantity: 1 });
      setAdding(false);
    }
  }

  function toggleEnabled() {
    if (!data) return;
    run(
      "enabled",
      () =>
        api<Overview>(`${base}/enabled`, {
          method: "PUT",
          body: JSON.stringify({ enabled: !data.enabled }),
        }),
      (r) =>
        r.enabled
          ? "A lista de espera voltou a aparecer na página de inscrição."
          : "A lista de espera foi desligada na página de inscrição. Quem já está na fila continua.",
    );
  }

  async function onExport() {
    setError(null);
    try {
      await apiDownload(`${base}.csv`, `lista-de-espera-${params.slug}.csv`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sem conexão.");
    }
  }

  const totals = useMemo(() => {
    const rows = data?.rows ?? [];
    const sum = (list: Row[]) => list.reduce((n, r) => n + r.quantity, 0);
    const waiting = rows.filter((r) => r.status === "waiting");
    const notified = rows.filter((r) => r.status === "notified");
    const registered = rows.filter((r) => r.status === "registered");
    return {
      waitingGroups: waiting.length,
      waitingPeople: sum(waiting),
      notifiedGroups: notified.length,
      notifiedPeople: sum(notified),
      registeredGroups: registered.length,
    };
  }, [data]);

  const shown = useMemo(() => {
    const q = plain(query.trim());
    const digits = query.replace(/\D/g, "");
    return (data?.rows ?? [])
      .filter((r) => {
        if (!matches(r, filter)) return false;
        if (!q) return true;
        const phone = (r.phone ?? "").replace(/\D/g, "");
        return (
          plain(`${r.name} ${r.email}`).includes(q) ||
          (digits.length >= 4 && phone.includes(digits))
        );
      })
      .sort((a, b) => {
        // Quem está ativo vem primeiro, na ordem da fila; o resto, do mais novo ao mais antigo.
        const active = (r: Row) =>
          r.status === "waiting" || r.status === "notified";
        if (active(a) !== active(b)) return active(a) ? -1 : 1;
        if (active(a)) return a.created_at.localeCompare(b.created_at);
        return b.created_at.localeCompare(a.created_at);
      });
  }, [data, query, filter]);

  if (!me || (!data && !error)) {
    return (
      <main className="grid min-h-dvh place-items-center px-4 text-center text-muted">
        Carregando…
      </main>
    );
  }
  if (!data) {
    return (
      <main className="grid min-h-dvh place-items-center px-4 text-center">
        <div className="space-y-3">
          <p className="text-danger">{error}</p>
          <Link href="/painel" className="text-sm font-semibold text-primary">
            ← Voltar ao painel
          </Link>
        </div>
      </main>
    );
  }

  const closed = data.event_status === "closed";
  const open = data.event_status === "open";
  const hasWaiting = totals.waitingGroups > 0;

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 md:py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/painel" className="text-sm font-semibold text-primary">
            ← Painel
          </Link>
          <h1 className="mt-2 text-3xl font-normal leading-tight text-strong">
            Lista de espera
          </h1>
          <p className="max-w-2xl text-muted">
            Quem quer uma vaga quando o evento está lotado ou com as inscrições
            encerradas. A fila segue a ordem de chegada.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button
              loading={busy === "next"}
              disabled={!hasWaiting || data.free_seats <= 0}
              onClick={callNext}
            >
              Chamar próximos da fila
            </Button>
          )}
          {canEdit && (
            <Button variant="secondary" onClick={() => setAdding((v) => !v)}>
              {adding ? "Fechar" : "Incluir pessoa"}
            </Button>
          )}
          <Button variant="secondary" onClick={onExport}>
            Exportar planilha (CSV)
          </Button>
        </div>
      </div>

      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="eyebrow">{EVENT_STATUS_LABEL[data.event_status]}</p>
            <p className="font-semibold text-strong">
              Lista de espera na página de inscrição:{" "}
              <span className={data.enabled ? "text-success" : "text-danger"}>
                {data.enabled ? "ligada" : "desligada"}
              </span>
            </p>
          </div>
          {canEdit && (
            <Button
              variant="secondary"
              loading={busy === "enabled"}
              onClick={toggleEnabled}
            >
              {data.enabled ? "Desligar" : "Ligar"}
            </Button>
          )}
        </div>
        <p className="text-sm text-muted">
          {open &&
            `Com as inscrições abertas, a fila aparece quando as vagas acabam e é chamada sozinha a cada cancelamento. A vaga fica guardada por ${data.hold_hours} horas para quem foi chamado.`}
          {closed &&
            `Com as inscrições encerradas, a página mostra a fila para quem quiser ser avisado. Nada é chamado sozinho: você escolhe quando chamar. Quem for chamado consegue se inscrever pelo link do e-mail, mesmo encerrado, e a vaga fica guardada por ${data.hold_hours} horas.`}
          {!open &&
            !closed &&
            "A fila só aparece na página quando as inscrições estão abertas e lotadas, ou encerradas."}
        </p>
      </Card>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          [
            "Na fila",
            totals.waitingPeople,
            `${totals.waitingGroups} ${totals.waitingGroups === 1 ? "inscrição" : "inscrições"}`,
          ],
          [
            "Chamados",
            totals.notifiedPeople,
            `${totals.notifiedGroups} com vaga guardada`,
          ],
          [
            "Já se inscreveram",
            totals.registeredGroups,
            "inscrições feitas pela fila",
          ],
          ["Vagas livres agora", data.free_seats, "sem as guardadas"],
        ].map(([label, value, hint]) => (
          <div key={label} className="rounded-xl bg-surface-1 p-3 text-center">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-2xl font-bold tabular-nums text-strong">
              {value}
            </dd>
            <p className="text-xs text-subtle">{hint}</p>
          </div>
        ))}
      </dl>

      {adding && canEdit && (
        <Card>
          <form onSubmit={onAdd} className="space-y-4">
            <h2 className="text-title font-semibold text-strong">
              Incluir pessoa na fila
            </h2>
            <p className="text-sm text-muted">
              Use quando alguém pedir por telefone ou WhatsApp. A pessoa recebe
              o e-mail de confirmação da fila.
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <Input
                label="Nome completo"
                required
                minLength={2}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
              <Input
                label="E-mail"
                type="email"
                inputMode="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
              <Input
                label="WhatsApp (opcional)"
                type="tel"
                inputMode="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
            <NumberField
              label="Quantas pessoas?"
              value={form.quantity}
              min={1}
              max={50}
              onChange={(quantity) => setForm({ ...form, quantity })}
            />
            <Button type="submit" loading={busy === "add"}>
              Incluir na fila
            </Button>
          </form>
        </Card>
      )}

      <div className="space-y-3">
        <Input
          label="Buscar"
          type="search"
          placeholder="Nome, e-mail ou telefone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Filtrar a fila"
        >
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cn(
                "min-h-[40px] whitespace-nowrap rounded-full border px-4 text-sm font-semibold transition",
                filter === f.key
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-border bg-line/[0.03] text-soft hover:bg-line/[0.07]",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted" aria-live="polite">
          Mostrando {shown.length} de {data.rows.length}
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

      {data.rows.length === 0 && (
        <Card>
          <p className="text-muted">
            Ninguém na lista de espera ainda. Quando o evento lotar ou as
            inscrições forem encerradas, a página de inscrição passa a oferecer
            a fila.
          </p>
        </Card>
      )}

      <ul className="space-y-3">
        {shown.map((r) => {
          const wa = r.phone ? whatsapp(r.phone) : null;
          const active = r.status === "waiting" || r.status === "notified";
          const canCall =
            r.status === "waiting" ||
            r.status === "notified" ||
            r.status === "expired";
          return (
            <li key={r.id}>
              <Card className={cn("space-y-3", !active && "opacity-80")}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-lg font-semibold text-strong">
                      {r.position !== null && (
                        <span className="mr-2 font-mono text-base text-primary">
                          #{r.position}
                        </span>
                      )}
                      {r.name}
                    </p>
                    <p className="text-sm text-muted">
                      {r.quantity} {r.quantity === 1 ? "pessoa" : "pessoas"} ·
                      entrou em {hm(r.created_at)}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <StatusPill row={r} />
                    {r.status === "notified" && r.hold_until && (
                      <span className="text-xs text-muted">
                        vaga guardada até {hm(r.hold_until)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
                  <a
                    href={`mailto:${r.email}`}
                    className="break-all text-fg underline-offset-2 hover:underline"
                  >
                    {r.email}
                  </a>
                  {r.phone && (
                    <span className="flex items-center gap-3">
                      <span className="text-fg">{r.phone}</span>
                      {wa && (
                        <a
                          href={wa}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-semibold text-primary"
                        >
                          WhatsApp ↗
                        </a>
                      )}
                    </span>
                  )}
                </div>
                {canEdit && (canCall || active) && (
                  <div className="flex flex-wrap gap-2">
                    {canCall && (
                      <Button
                        variant="secondary"
                        loading={busy === `call-${r.id}`}
                        onClick={() => callOne(r)}
                      >
                        {r.status === "notified"
                          ? "Renovar e reenviar aviso"
                          : "Chamar agora"}
                      </Button>
                    )}
                    {active && (
                      <Button
                        variant="ghost-danger"
                        loading={busy === `del-${r.id}`}
                        onClick={() => remove(r)}
                      >
                        Tirar da fila
                      </Button>
                    )}
                  </div>
                )}
              </Card>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
