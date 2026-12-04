/**
 * Detection d'anomalies sur les donnees saisies a la main - ce qui a permis
 * de trouver, le 4 decembre 2026, des saisies manuelles avec une annee ou un
 * mois corrompu (ex. "0026-11-02" au lieu de "2026-11-02") et des doublons
 * exacts, tous invisibles dans l'interface normale et causant des ecarts de
 * montant entre les differents documents (rapport officiel, rapport
 * mensuel, fiche d'emargement). Ce module en fait un outil reutilisable
 * depuis /admin/anomalies plutot qu'une investigation SQL ponctuelle.
 */
import { prisma } from "@/lib/db";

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

export async function detecterAnomalies(): Promise<Anomalie[]> {
  const anomalies: Anomalie[] = [];

  const [saisies, periodes, professeursPermanents] = await Promise.all([
    prisma.saisieHeuresManuelle.findMany({ include: { professeur: true, periode: true } }),
    prisma.periode.findMany({ orderBy: { dateDebut: "asc" } }),
    prisma.professeur.findMany({ where: { actif: true, statut: "PERMANENT" } }),
  ]);

  // 1. Dates suspectes : en dehors de la plage couverte par TOUTES les
  // periodes connues - une annee/mois mal saisi (0026, 2023...) tombe
  // systematiquement en dehors de cette plage.
  if (periodes.length > 0) {
    const bornes = periodes.reduce(
      (acc, p) => ({
        debut: p.dateDebut < acc.debut ? p.dateDebut : acc.debut,
        fin: p.dateFin > acc.fin ? p.dateFin : acc.fin,
      }),
      { debut: periodes[0].dateDebut, fin: periodes[0].dateFin }
    );
    for (const s of saisies) {
      if (s.date < bornes.debut || s.date > bornes.fin) {
        anomalies.push({
          type: "DATE_SUSPECTE",
          saisieId: s.id,
          professeur: `${s.professeur.nom} ${s.professeur.prenom}`,
          date: s.date,
          periodeActuelleId: s.periodeId,
          periodeActuelleLibelle: s.periode.libelle,
          detail: `Hors de la plage connue (${bornes.debut.toISOString().slice(0, 10)} au ${bornes.fin.toISOString().slice(0, 10)}) - année ou mois probablement mal saisi.`,
        });
      }
    }
  }

  // 2. Doublons : meme professeur, meme jour, memes horaires, meme duree,
  // meme matiere.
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

  // 3. Periode incoherente : la date tombe dans la plage d'UNE AUTRE periode
  // que celle assignee - jamais l'inverse (une saisie datee avant le debut
  // de sa propre periode est le rattrapage volontaire documente dans
  // calculerComptabilisation, pas une anomalie).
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

  // 4. Permanent sans salaire fixe ou quota configure (voir
  // src/app/admin/professeurs/actions.ts, qui bloque ce cas a la creation/
  // modification depuis peu - ce controle couvre les fiches anciennes).
  for (const p of professeursPermanents) {
    if (!p.salaireFixeMensuel || !p.quotaHeuresMensuelMin) {
      anomalies.push({ type: "PERMANENT_INCOMPLET", professeurId: p.id, nom: p.nom, prenom: p.prenom });
    }
  }

  // 5. Periodes qui se chevauchent (voir src/app/admin/periodes/actions.ts,
  // qui bloque la creation d'une nouvelle periode chevauchante - ce controle
  // couvre les periodes deja existantes).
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
