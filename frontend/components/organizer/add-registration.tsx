"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError, type AgeGroup } from "@/lib/api";
import { cn } from "@/lib/cn";

type Person = {
  key: number;
  name: string;
  age_group: AgeGroup;
  priority: boolean;
  accessibility_need: string;
};

const AGES: Array<{ value: AgeGroup; label: string }> = [
  { value: "adulto", label: "Adulto" },
  { value: "crianca", label: "Criança" },
  { value: "idoso", label: "Idoso" },
];

let nextKey = 1;
const blank = (): Person => ({
  key: nextKey++,
  name: "",
  age_group: "adulto",
  priority: false,
  accessibility_need: "",
});

/**
 * Inscrição feita pelo administrador, valendo também com as inscrições encerradas.
 * Só é mostrada a quem tem permissão de editar o evento (a API confere de novo).
 */
export function AddRegistration<T>({
  endpoint,
  onCreated,
  onClose,
}: {
  endpoint: string;
  onCreated: (registration: T) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [people, setPeople] = useState<Person[]>([blank()]);
  const [sendEmail, setSendEmail] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update(key: number, patch: Partial<Person>) {
    setPeople((list) =>
      list.map((p) => (p.key === key ? { ...p, ...patch } : p)),
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const created = await api<T>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          buyer_name: name,
          buyer_email: email,
          buyer_phone: phone || null,
          send_email: sendEmail,
          attendees: people.map((p) => ({
            name: p.name,
            age_group: p.age_group,
            priority: p.priority,
            accessibility_need: p.accessibility_need || null,
          })),
        }),
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sem conexão.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="space-y-5">
      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <h2 className="text-xl font-bold text-strong">Inscrever pessoas</h2>
          <p className="text-sm text-muted">
            Funciona mesmo com as inscrições encerradas. Respeita a lotação e
            uma inscrição por e-mail.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Nome do responsável"
            required
            minLength={2}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            label="E-mail"
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Input
            label="WhatsApp (opcional)"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>

        <ol className="space-y-3">
          {people.map((p, i) => (
            <li
              key={p.key}
              className="space-y-3 rounded-2xl border border-border p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-muted">
                  Pessoa {i + 1}
                </p>
                {people.length > 1 && (
                  <button
                    type="button"
                    className="min-h-touch px-2 text-sm font-semibold text-danger"
                    onClick={() =>
                      setPeople((list) => list.filter((x) => x.key !== p.key))
                    }
                  >
                    Remover
                  </button>
                )}
              </div>
              <Input
                label="Nome"
                required
                minLength={2}
                autoComplete="off"
                value={p.name}
                onChange={(e) => update(p.key, { name: e.target.value })}
              />
              <div
                role="radiogroup"
                aria-label="Faixa etária"
                className="grid grid-cols-3 gap-2"
              >
                {AGES.map((age) => (
                  <button
                    key={age.value}
                    type="button"
                    role="radio"
                    aria-checked={p.age_group === age.value}
                    onClick={() => update(p.key, { age_group: age.value })}
                    className={cn(
                      "min-h-touch rounded-xl border text-sm font-semibold",
                      p.age_group === age.value
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-surface text-fg",
                    )}
                  >
                    {age.label}
                  </button>
                ))}
              </div>
              <label className="flex cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={p.priority}
                  onChange={(e) =>
                    update(p.key, { priority: e.target.checked })
                  }
                  className="size-5 shrink-0 accent-[rgb(var(--rgb-brand))]"
                />
                <span className="font-medium">Atendimento prioritário</span>
              </label>
              {p.priority && (
                <Input
                  label="Como podemos ajudar? (opcional)"
                  placeholder="Ex.: cadeirante"
                  maxLength={200}
                  value={p.accessibility_need}
                  onChange={(e) =>
                    update(p.key, { accessibility_need: e.target.value })
                  }
                />
              )}
            </li>
          ))}
        </ol>

        {people.length < 50 && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setPeople((list) => [...list, blank()])}
          >
            + Adicionar pessoa
          </Button>
        )}

        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
            className="mt-1 size-5 shrink-0 accent-[rgb(var(--rgb-brand))]"
          />
          <span>
            <span className="font-medium">Enviar o ingresso por e-mail</span>
            <span className="block text-sm text-muted">
              O responsável recebe os QR Codes e o link “Meus ingressos”.
            </span>
          </span>
        </label>

        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={loading}>
            Inscrever
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
        </div>
      </form>
    </Card>
  );
}
