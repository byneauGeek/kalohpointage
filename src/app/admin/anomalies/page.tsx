import { AlertTriangle, PlayCircle, ShieldCheck } from "lucide-react";
import { exigerRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { detecterAnomalies, periodeCourante } from "@/lib/anomalies";
import { corrigerSaisieManuelleAction, supprimerDoublonAction } from "./actions";
import { PeriodeSelector } from "./PeriodeSelector";
import { PageHeader } from "@/components/ui/PageHeader";
import { Card, CardTitle } from "@/components/ui/Card";
import { Input, Select } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";

const MESSAGES_SUCCES: Record<string, string> = {
  corrige: "Saisie corrigée.",
  supprime: "Doublon supprimé.",
};
const MESSAGES_ERREUR: Record<string, string> = {
  invalide: "Données invalides.",
  introuvable: "Saisie introuvable (déjà supprimée ?).",
};

export default async function PageAnomalies({
  searchParams,
}: {
  searchParams: Promise<{ analyse?: string; periodeId?: string; succes?: string; erreur?: string }>;
}) {
  await exigerRole(["ADMIN"]);
  const { analyse, periodeId, succes, erreur } = await searchParams;

  const periodes = await prisma.periode.findMany({ orderBy: { dateDebut: "desc" } });
  const periodeParDefaut = periodeCourante(periodes);
  const periodeChoisieId = periodeId ? Number(periodeId) : periodeParDefaut?.id ?? periodes[0]?.id ?? null;
  const periodeChoisie = periodes.find((p) => p.id === periodeChoisieId);

  const anomalies = analyse ? await detecterAnomalies(periodeChoisieId) : null;

  const datesSuspectes = (anomalies ?? []).filter((a) => a.type === "DATE_SUSPECTE");
  const doublons = (anomalies ?? []).filter((a) => a.type === "DOUBLON");
  const periodesIncoherentes = (anomalies ?? []).filter((a) => a.type === "PERIODE_INCOHERENTE");
  const permanentsIncomplets = (anomalies ?? []).filter((a) => a.type === "PERMANENT_INCOMPLET");
  const periodesChevauchantes = (anomalies ?? []).filter((a) => a.type === "PERIODES_CHEVAUCHANTES");

  return (
    <div>
      <PageHeader
        title="Détection d'anomalies"
        description="Dates incohérentes, doublons, périodes et fiches professeur mal configurées"
      />

      {succes && MESSAGES_SUCCES[succes] && (
        <p className="mb-4 max-w-3xl rounded-lg bg-[var(--color-success-bg)] px-3 py-2 text-sm text-[var(--color-success)]">
          {MESSAGES_SUCCES[succes]}
        </p>
      )}
      {erreur && MESSAGES_ERREUR[erreur] && (
        <p className="mb-4 max-w-3xl rounded-lg bg-[var(--color-danger-bg)] px-3 py-2 text-sm text-[var(--color-danger)]">
          {MESSAGES_ERREUR[erreur]}
        </p>
      )}

      <Reveal>
        <Card className="mb-6 max-w-2xl">
          <p className="mb-3 text-sm text-[var(--color-navy-900)]/60">
            Recherche, pour la période choisie ci-dessous (le mois en cours par défaut), les saisies manuelles avec
            une date suspecte, en double, ou rattachées à la mauvaise période. Vérifie aussi, sans lien avec le
            mois choisi, les professeurs Permanents sans salaire fixe ou quota et les périodes qui se chevauchent.
          </p>
          {periodes.length > 0 && <PeriodeSelector periodes={periodes} valeur={periodeChoisieId ?? undefined} />}
          <a href={`/admin/anomalies?analyse=1${periodeChoisieId ? `&periodeId=${periodeChoisieId}` : ""}`}>
            <Button type="button">
              <PlayCircle size={16} />
              Lancer la détection{periodeChoisie ? ` pour ${periodeChoisie.libelle}` : ""}
            </Button>
          </a>
        </Card>
      </Reveal>

      {anomalies && (
        <>
          {anomalies.length === 0 && (
            <Reveal delay={0.04}>
              <Card className="max-w-2xl">
                <p className="flex items-center gap-2 text-sm text-[var(--color-success)]">
                  <ShieldCheck size={16} />
                  Aucune anomalie détectée.
                </p>
              </Card>
            </Reveal>
          )}

          {datesSuspectes.length > 0 && (
            <Reveal delay={0.04}>
              <Card className="mb-6 max-w-4xl">
                <CardTitle className="flex items-center gap-1.5">
                  <AlertTriangle size={15} className="text-[var(--color-warning)]" />
                  Dates suspectes ({datesSuspectes.length})
                </CardTitle>
                <div className="flex flex-col gap-2">
                  {datesSuspectes.map((a) => {
                    if (a.type !== "DATE_SUSPECTE") return null;
                    return (
                      <form
                        key={a.saisieId}
                        action={corrigerSaisieManuelleAction}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--color-navy-900)]/8 p-2.5 text-sm"
                      >
                        <input type="hidden" name="id" value={a.saisieId} />
                        <input type="hidden" name="retourPeriodeId" value={periodeChoisieId ?? ""} />
                        <span className="min-w-[200px] flex-1">
                          <span className="font-medium text-[var(--color-navy-900)]">{a.professeur}</span>
                          <span className="block text-xs text-[var(--color-navy-900)]/50">{a.detail}</span>
                        </span>
                        <Input type="date" name="date" defaultValue={a.date.toISOString().slice(0, 10)} className="w-auto" />
                        <Select name="periodeId" defaultValue={a.periodeActuelleId} className="w-auto">
                          {periodes.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.libelle}
                            </option>
                          ))}
                        </Select>
                        <Button type="submit" size="sm" variant="outline">
                          Corriger
                        </Button>
                      </form>
                    );
                  })}
                </div>
              </Card>
            </Reveal>
          )}

          {doublons.length > 0 && (
            <Reveal delay={0.08}>
              <Card className="mb-6 max-w-4xl">
                <CardTitle className="flex items-center gap-1.5">
                  <AlertTriangle size={15} className="text-[var(--color-warning)]" />
                  Doublons ({doublons.length})
                </CardTitle>
                <div className="flex flex-col gap-2">
                  {doublons.map((a, i) => {
                    if (a.type !== "DOUBLON") return null;
                    return (
                      <div key={i} className="rounded-lg border border-[var(--color-navy-900)]/8 p-2.5 text-sm">
                        <p className="mb-1.5">
                          <span className="font-medium text-[var(--color-navy-900)]">{a.professeur}</span> —{" "}
                          {a.date.toISOString().slice(0, 10)} — {(a.dureeMin / 60).toFixed(2)} h —{" "}
                          {a.ids.length} saisies identiques
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {a.ids.map((id) => (
                            <form key={id} action={supprimerDoublonAction}>
                              <input type="hidden" name="id" value={id} />
                              <input type="hidden" name="retourPeriodeId" value={periodeChoisieId ?? ""} />
                              <Button type="submit" size="sm" variant="outline" className="text-[var(--color-danger)]">
                                Supprimer #{id}
                              </Button>
                            </form>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            </Reveal>
          )}

          {periodesIncoherentes.length > 0 && (
            <Reveal delay={0.12}>
              <Card className="mb-6 max-w-4xl">
                <CardTitle className="flex items-center gap-1.5">
                  <AlertTriangle size={15} className="text-[var(--color-warning)]" />
                  Période incohérente ({periodesIncoherentes.length})
                </CardTitle>
                <div className="flex flex-col gap-2">
                  {periodesIncoherentes.map((a) => {
                    if (a.type !== "PERIODE_INCOHERENTE") return null;
                    return (
                      <form
                        key={a.saisieId}
                        action={corrigerSaisieManuelleAction}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--color-navy-900)]/8 p-2.5 text-sm"
                      >
                        <input type="hidden" name="id" value={a.saisieId} />
                        <input type="hidden" name="retourPeriodeId" value={periodeChoisieId ?? ""} />
                        <span className="min-w-[240px] flex-1">
                          <span className="font-medium text-[var(--color-navy-900)]">{a.professeur}</span> —{" "}
                          {a.date.toISOString().slice(0, 10)}
                          <span className="block text-xs text-[var(--color-navy-900)]/50">
                            rattachée à « {a.periodeActuelleLibelle} », semble appartenir à « {a.periodeSuggereeLibelle} »
                          </span>
                        </span>
                        <Input type="date" name="date" defaultValue={a.date.toISOString().slice(0, 10)} className="w-auto" />
                        <Select name="periodeId" defaultValue={a.periodeSuggereeId} className="w-auto">
                          {periodes.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.libelle}
                            </option>
                          ))}
                        </Select>
                        <Button type="submit" size="sm" variant="outline">
                          Corriger
                        </Button>
                      </form>
                    );
                  })}
                </div>
              </Card>
            </Reveal>
          )}

          {permanentsIncomplets.length > 0 && (
            <Reveal delay={0.16}>
              <Card className="mb-6 max-w-2xl">
                <CardTitle className="flex items-center gap-1.5">
                  <AlertTriangle size={15} className="text-[var(--color-warning)]" />
                  Permanents mal configurés ({permanentsIncomplets.length})
                </CardTitle>
                <ul className="flex flex-col gap-1.5 text-sm">
                  {permanentsIncomplets.map((a) => {
                    if (a.type !== "PERMANENT_INCOMPLET") return null;
                    return (
                      <li key={a.professeurId}>
                        {a.nom} {a.prenom} — sans salaire fixe ou quota —{" "}
                        <a href={`/admin/professeurs/${a.professeurId}`} className="font-medium text-[var(--color-navy-800)] hover:underline">
                          corriger la fiche
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </Reveal>
          )}

          {periodesChevauchantes.length > 0 && (
            <Reveal delay={0.2}>
              <Card className="max-w-2xl">
                <CardTitle className="flex items-center gap-1.5">
                  <AlertTriangle size={15} className="text-[var(--color-warning)]" />
                  Périodes qui se chevauchent ({periodesChevauchantes.length})
                </CardTitle>
                <ul className="flex flex-col gap-1.5 text-sm">
                  {periodesChevauchantes.map((a, i) => {
                    if (a.type !== "PERIODES_CHEVAUCHANTES") return null;
                    return (
                      <li key={i}>
                        « {a.periodeALibelle} » et « {a.periodeBLibelle} » —{" "}
                        <a href="/admin/periodes" className="font-medium text-[var(--color-navy-800)] hover:underline">
                          voir les périodes
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </Reveal>
          )}
        </>
      )}
    </div>
  );
}
