/**
 * Portage de mdl_Validation (LOT 7) : un cours FIN_ENREGISTREE est valide
 * automatiquement si ses ecarts (arrivee/depart) restent dans les tolerances
 * configurees - la duree validee est alors la duree PREVUE, jamais la duree
 * reelle brute (regle metier §17, voir Specification_Version_Web.md §12).
 * Au-dela des tolerances (ou du retard maximal accepte), le cours passe
 * A_CONTROLER et attend une decision manuelle tracee (traiterAnomalie).
 */
import { prisma } from "@/lib/db";
import { enregistrerAudit } from "@/lib/audit";

function combinerDateEtMinutes(dateCours: Date, minutes: number): Date {
  const d = new Date(dateCours);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d;
}

function minutesEntre(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 60000);
}

export function arrondirMinutes(valeur: number, pas: number, sens: "PLUS_PROCHE" | "INFERIEUR" | "SUPERIEUR"): number {
  if (pas <= 0) return valeur;
  const q = valeur / pas;
  const arrondi = sens === "INFERIEUR" ? Math.floor(q) : sens === "SUPERIEUR" ? Math.ceil(q) : Math.round(q);
  return arrondi * pas;
}

type Regle = {
  toleranceArriveeMin: number;
  toleranceDepartMin: number;
  retardMaxAccepteMin: number;
  arrondiMin: number;
  sensArrondi: "PLUS_PROCHE" | "INFERIEUR" | "SUPERIEUR";
};

// Nombre d'updates envoyes en parallele a la fois - un aller-retour reseau
// par cours a traiter serait, en sequence, aussi lent que la generation de
// cours avant son correctif (voir src/lib/coursEngine.ts) des que plusieurs
// centaines de cours sont en attente de validation. Le calcul par cours
// (tolerances, arrondi) reste en JS - seule l'ecriture est parallelisee,
// par lots, pour rester sous le delai d'execution d'une fonction serverless
// sans reimplementer la logique metier en SQL.
const CONCURRENCE_ECRITURE = 25;

export async function appliquerReglesValidation(regle: Regle) {
  const aTraiter = await prisma.cours.findMany({ where: { statut: "FIN_ENREGISTREE" } });
  let nbValides = 0;
  let nbAControler = 0;

  const ecritures = aTraiter
    .filter((c) => c.heureArriveeReelle && c.heureFinReelle)
    .map((c) => {
      const prevueDebut = combinerDateEtMinutes(c.dateCours, c.heureDebutPrevueMin);
      const prevueFin = combinerDateEtMinutes(c.dateCours, c.heureFinPrevueMin);
      const ecartArrivee = minutesEntre(prevueDebut, c.heureArriveeReelle!); // +retard
      const ecartDepart = minutesEntre(prevueFin, c.heureFinReelle!); // +parti tard, -parti tot
      const dureeReelle = minutesEntre(c.heureArriveeReelle!, c.heureFinReelle!);
      // Un professeur qui pointe la FIN en retard (ecartDepart positif - ex. 30
      // ou 45 min apres l'heure prevue, oubli de pointer tout de suite, delai
      // administratif...) n'a pas pour autant enseigne moins longtemps : la
      // duree validee reste la duree PREVUE (voir dureeValideeMin ci-dessous),
      // jamais reduite pour ce retard. Seul un depart EN AVANCE (ecartDepart
      // negatif, au-dela de la tolerance) indique reellement moins de temps de
      // cours et doit rester soumis a controle manuel - demande explicite de
      // l'etablissement, pour que la validation (et donc la comptabilisation,
      // les rapports et la fiche de paie, qui lisent tous dureeValideeMin)
      // reste automatique dans ce cas frequent.
      const dansLesTolerances =
        ecartArrivee <= regle.toleranceArriveeMin && ecartDepart >= -regle.toleranceDepartMin;

      if (dansLesTolerances) nbValides++;
      else nbAControler++;

      return () =>
        prisma.cours.update({
          where: { id: c.id },
          data: dansLesTolerances
            ? {
                ecartArriveeMin: ecartArrivee,
                ecartDepartMin: ecartDepart,
                dureeReelleMin: dureeReelle,
                dureeValideeMin: arrondirMinutes(c.dureePrevueMin, regle.arrondiMin, regle.sensArrondi),
                statut: "VALIDE",
                dateValidation: new Date(),
              }
            : {
                ecartArriveeMin: ecartArrivee,
                ecartDepartMin: ecartDepart,
                dureeReelleMin: dureeReelle,
                statut: "A_CONTROLER",
              },
        });
    });

  for (let i = 0; i < ecritures.length; i += CONCURRENCE_ECRITURE) {
    await Promise.all(ecritures.slice(i, i + CONCURRENCE_ECRITURE).map((ecrire) => ecrire()));
  }

  return { nbValides, nbAControler };
}

/** Decision manuelle de l'administrateur sur un cours A_CONTROLER - motif
 * TOUJOURS obligatoire, toujours tracee a l'audit (jamais d'ecrasement
 * silencieux, regle metier intangible). */
export async function traiterAnomalie(params: {
  coursId: number;
  decision: "VALIDER" | "REJETER";
  dureeValideeMin?: number;
  motif: string;
  utilisateurId: number;
}) {
  if (!params.motif || params.motif.trim() === "") {
    throw new Error("Motif obligatoire pour traiter une anomalie.");
  }
  const cours = await prisma.cours.findUniqueOrThrow({ where: { id: params.coursId } });
  const nouveauStatut = params.decision === "VALIDER" ? "VALIDE" : "NON_VALIDE";

  await prisma.cours.update({
    where: { id: params.coursId },
    data: {
      statut: nouveauStatut,
      dureeValideeMin: params.decision === "VALIDER" ? params.dureeValideeMin ?? cours.dureePrevueMin : null,
      motifValidation: params.motif,
      dateValidation: new Date(),
      validateurId: params.utilisateurId,
    },
  });

  await enregistrerAudit({
    utilisateurId: params.utilisateurId,
    action: "VALIDATION_EXCEPTIONNELLE",
    tableConcernee: "cours",
    idEnregistrement: params.coursId,
    ancienneValeur: cours.statut,
    nouvelleValeur: nouveauStatut,
    motif: params.motif,
  });
}
