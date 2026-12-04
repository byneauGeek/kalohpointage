/**
 * Detection d'anomalies sur les donnees saisies a la main - ce qui a permis
 * de trouver, le 4 decembre 2026, des saisies manuelles avec une annee ou un
 * mois corrompu (ex. "0026-11-02" au lieu de "2026-11-02") et des doublons
 * exacts, tous invisibles dans l'interface normale et causant des ecarts de
 * montant entre les differents documents (rapport officiel, rapport
 * mensuel, fiche d'emargement). Ce module en fait un outil reutilisable
 * depuis /admin/anomalies plutot qu'une investigation SQL ponctuelle.
 *
 * Les controles sur les saisies manuelles (dates suspectes, doublons,
 * periode incoherente) sont scopes a UNE periode (par defaut celle du mois
 * en cours, voir perioduCourante ci-dessous) plutot que verifies sur toute
 * l'historique : une periode comme "26-27" contient volontairement des
 * centaines de saisies de rattrapage datees avant son debut officiel (voir
 * calculerComptabilisation) - les verifier sans ce filtre noierait les
 * vraies anomalies du mois sous des centaines de faux positifs legitimes.
 */
import { prisma } from "@/lib/db";
import { aujourdhuiUTC } from "@/lib/pointage";
import type { Periode } from "@prisma/client";

export type AnomalieDateSuspecte = {
  type: "DATE_SUSPECTE";
  saisieId: number;
  professeur: string;
  date: Date;
  periodeActuelleId: number;
  periodeActuelleLibelle: string;
  detail: string;
};

export type AnomalieDoublon = {
  type: "DOUBLON";
  professeur: string;
  date: Date;
  dureeMin: number;
  ids: number[];
};

export type AnomaliePeriodeIncoherente = {
  type: "PERIODE_INCOHERENTE";
  saisieId: number;
  professeur: string;
  date: Date;
  periodeActuelleId: number;
  periodeActuelleLibelle: string;
  periodeSuggereeId: number;
  periodeSuggereeLibelle: string;
};

export type AnomaliePermanentIncomplet = {
  type: "PERMANENT_INCOMPLET";
  professeurId: number;
  nom: string;
  prenom: string;
};

export type AnomaliePeriodesChevauchantes = {
  type: "PERIODES_CHEVAUCHANTES";
  periodeALibelle: string;
  periodeBLibelle: string;
};

export type Anomalie =
  | AnomalieDateSuspecte
  | AnomalieDoublon
  | AnomaliePeriodeIncoherente
  | AnomaliePermanentIncomplet
  | AnomaliePeriodesChevauchantes;

/** La periode dont la plage couvre aujourd'hui (le "mois en cours") - celle
 * proposee par defaut a la detection. Null s'il n'y en a pas (ex. aucune
 * periode encore creee pour le mois courant). */
export function periodeCourante(periodes: Periode[]): Periode | null {
  const auj = aujourdhuiUTC();
  return periodes.find((p) => p.dateDebut <= auj && p.dateFin >= auj) ?? null;
}

/** Une annee plausible pour une saisie de CETTE periode : celle de son
 * debut ou de sa fin (couvre les periodes qui chevauchent une annee civile,
 * et le rattrapage date avant le debut officiel de la periode, tant que
 * l'annee elle-meme reste la bonne - voir le docstring du fichier). */
function anneesPlausibles(periode: Periode): Set<number> {
  return new Set([periode.dateDebut.getUTCFullYear(), periode.dateFin.getUTCFullYear()]);
}

/** Detecte les anomalies des saisies manuelles d'UNE periode (le mois en
 * cours par defaut - voir periodeCourante) ainsi que, toujours de maniere
 * globale (non specifiques a un mois), les permanents mal configures et les
 * periodes qui se chevauchent. */
export async function detecterAnomalies(periodeId: number | null): Promise<Anomalie[]> {
  const anomalies: Anomalie[] = [];

  const [periodes, professeursPermanents] = await Promise.all([
    prisma.periode.findMany({ orderBy: { dateDebut: "asc" } }),
    prisma.professeur.findMany({ where: { actif: true, statut: "PERMANENT" } }),
  ]);

  if (periodeId !== null) {
    const periode = periodes.find((p) => p.id === periodeId);
    if (periode) {
      const saisies = await prisma.saisieHeuresManuelle.findMany({
        where: { periodeId },
        include: { professeur: true, periode: true },
      });
      const annees = anneesPlausibles(periode);

      // 1. Dates suspectes : annee incoherente avec celle de LA periode
      // assignee - une saisie de rattrapage datee avant le debut officiel
      // de la periode reste normale tant que l'annee est la bonne.
      for (const s of saisies) {
        if (!annees.has(s.date.getUTCFullYear())) {
          anomalies.push({
            type: "DATE_SUSPECTE",
            saisieId: s.id,
            professeur: `${s.professeur.nom} ${s.professeur.prenom}`,
            date: s.date,
            periodeActuelleId: s.periodeId,
            periodeActuelleLibelle: s.periode.libelle,
            detail: `Année incohérente avec la période « ${periode.libelle} » - année ou mois probablement mal saisi.`,
          });
        }
      }

      // 2. Doublons : meme professeur, meme jour, memes horaires, meme
      // duree, meme matiere, au sein de cette periode.
      const parGroupe = new Map<string, typeof saisies>();
      for (const s of saisies) {
        const cle = `${s.professeurId}|${s.date.toISOString()}|${s.heureArriveeMin}|${s.heureDepartMin}|${s.dureeMin}|${s.matiereId ?? "null"}`;
        if (!parGroupe.has(cle)) parGroupe.set(cle, []);
        parGroupe.get(cle)!.push(s);
      }
      for (const groupe of parGroupe.values()) {
        if (groupe.length > 1) {
          anomalies.push({
            type: "DOUBLON",
            professeur: `${groupe[0].professeur.nom} ${groupe[0].professeur.prenom}`,
            date: groupe[0].date,
            dureeMin: groupe[0].dureeMin,
            ids: groupe.map((s) => s.id),
          });
        }
      }

      // 3. Periode incoherente : la date tombe dans la plage d'UNE AUTRE
      // periode que celle assignee - jamais l'inverse (une saisie datee
      // avant le debut de sa propre periode est le rattrapage volontaire).
      for (const s of saisies) {
        const meilleure = periodes.find((p) => p.id !== s.periodeId && s.date >= p.dateDebut && s.date <= p.dateFin);
        if (meilleure) {
          anomalies.push({
            type: "PERIODE_INCOHERENTE",
            saisieId: s.id,
            professeur: `${s.professeur.nom} ${s.professeur.prenom}`,
            date: s.date,
            periodeActuelleId: s.periodeId,
            periodeActuelleLibelle: s.periode.libelle,
            periodeSuggereeId: meilleure.id,
            periodeSuggereeLibelle: meilleure.libelle,
          });
        }
      }
    }
  }

  // 4. Permanent sans salaire fixe ou quota configure (voir
  // src/app/admin/professeurs/actions.ts, qui bloque ce cas a la creation/
  // modification depuis peu - ce controle couvre les fiches anciennes).
  // Pas specifique a un mois : une fiche professeur reste valable au-dela.
  for (const p of professeursPermanents) {
    if (!p.salaireFixeMensuel || !p.quotaHeuresMensuelMin) {
      anomalies.push({ type: "PERMANENT_INCOMPLET", professeurId: p.id, nom: p.nom, prenom: p.prenom });
    }
  }

  // 5. Periodes qui se chevauchent (voir src/app/admin/periodes/actions.ts,
  // qui bloque la creation d'une nouvelle periode chevauchante - ce controle
  // couvre les periodes deja existantes). Pas specifique a un mois non plus.
  for (let i = 0; i < periodes.length; i++) {
    for (let j = i + 1; j < periodes.length; j++) {
      const a = periodes[i];
      const b = periodes[j];
      if (a.dateDebut <= b.dateFin && a.dateFin >= b.dateDebut) {
        anomalies.push({ type: "PERIODES_CHEVAUCHANTES", periodeALibelle: a.libelle, periodeBLibelle: b.libelle });
      }
    }
  }

  return anomalies;
}
