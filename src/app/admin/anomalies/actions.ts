"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { exigerRole } from "@/lib/auth";
import { enregistrerAudit } from "@/lib/audit";

/** Corrige la date et/ou la periode d'une saisie manuelle signalee par la
 * detection d'anomalies (date suspecte ou mauvaise periode) - jusqu'ici
 * aucune modification n'etait possible une fois la saisie enregistree,
 * seule la suppression existait (voir /admin/heures-manuelles). */
export async function corrigerSaisieManuelleAction(formData: FormData) {
  const session = await exigerRole(["ADMIN"]);
  const id = Number(formData.get("id"));
  const date = String(formData.get("date") ?? "");
  const periodeId = Number(formData.get("periodeId"));
  const retourPeriodeId = String(formData.get("retourPeriodeId") ?? "");
  const retour = `/admin/anomalies?analyse=1${retourPeriodeId ? `&periodeId=${retourPeriodeId}` : ""}`;
  if (!id || !date || !periodeId) redirect(`${retour}&erreur=invalide`);

  const avant = await prisma.saisieHeuresManuelle.findUnique({ where: { id } });
  if (!avant) redirect(`${retour}&erreur=introuvable`);

  await prisma.saisieHeuresManuelle.update({ where: { id }, data: { date: new Date(date), periodeId } });

  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "CORRECTION_ANOMALIE_SAISIE_MANUELLE",
    tableConcernee: "saisies_heures_manuelles",
    idEnregistrement: id,
    ancienneValeur: `${avant.date.toISOString().slice(0, 10)} (période ${avant.periodeId})`,
    nouvelleValeur: `${date} (période ${periodeId})`,
  });

  revalidatePath("/admin/anomalies");
  revalidatePath("/admin/heures-manuelles");
  revalidatePath("/admin/comptabilisation");
  redirect(`${retour}&succes=corrige`);
}

/** Supprime une saisie manuelle identifiee comme doublon par la detection
 * d'anomalies - action distincte de supprimerSaisieManuelle
 * (admin/heures-manuelles/actions.ts) uniquement pour revenir sur la page
 * d'anomalies plutot que sur la liste des heures manuelles. */
export async function supprimerDoublonAction(formData: FormData) {
  const session = await exigerRole(["ADMIN"]);
  const id = Number(formData.get("id"));
  const retourPeriodeId = String(formData.get("retourPeriodeId") ?? "");
  const retour = `/admin/anomalies?analyse=1${retourPeriodeId ? `&periodeId=${retourPeriodeId}` : ""}`;

  const saisie = await prisma.saisieHeuresManuelle.findUnique({ where: { id } });
  if (!saisie) redirect(`${retour}&erreur=introuvable`);

  await prisma.saisieHeuresManuelle.delete({ where: { id } });

  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "SUPPRESSION_DOUBLON_SAISIE_MANUELLE",
    tableConcernee: "saisies_heures_manuelles",
    idEnregistrement: id,
    ancienneValeur: `${saisie.date.toISOString().slice(0, 10)} ${(saisie.dureeMin / 60).toFixed(2)} h`,
  });

  revalidatePath("/admin/anomalies");
  revalidatePath("/admin/heures-manuelles");
  revalidatePath("/admin/comptabilisation");
  redirect(`${retour}&succes=supprime`);
}
