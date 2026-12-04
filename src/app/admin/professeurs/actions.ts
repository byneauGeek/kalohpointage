"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { exigerRole } from "@/lib/auth";
import { enregistrerAudit } from "@/lib/audit";

export async function creerProfesseur(formData: FormData) {
  const session = await exigerRole(["ADMIN"]);

  const statut = String(formData.get("statut"));
  const salaireFixe = formData.get("salaireFixeMensuel");
  const quota = formData.get("quotaHeuresMensuel");

  // Regle de paie intangible (Specification_Version_Web.md §3/§6) : un
  // Permanent touche TOUJOURS son salaire fixe mensuel, meme sous son quota -
  // les heures au-dela ne sont que le supplement. Sans salaire fixe ET quota
  // configures ici, calculerComptabilisation (src/lib/comptabilisation.ts)
  // le traite comme un Vacataire (heures x taux, AUCUN salaire garanti) - un
  // Permanent mal configure perdrait donc silencieusement son salaire de
  // base. On bloque la creation plutot que de laisser cet etat incorrect
  // s'installer.
  if (statut === "PERMANENT" && (!salaireFixe || Number(salaireFixe) <= 0 || !quota || Number(quota) <= 0)) {
    redirect("/admin/professeurs?erreur=permanent_incomplet");
  }

  let professeur;
  try {
    professeur = await prisma.professeur.create({
      data: {
        matricule: String(formData.get("matricule")).trim(),
        nom: String(formData.get("nom")).trim(),
        prenom: String(formData.get("prenom")).trim(),
        telephone: String(formData.get("telephone") ?? "").trim() || null,
        email: String(formData.get("email") ?? "").trim() || null,
        statut: statut as "PERMANENT" | "VACATAIRE",
        tauxHoraireSpecifique: formData.get("tauxHoraireSpecifique")
          ? Number(formData.get("tauxHoraireSpecifique"))
          : null,
        salaireFixeMensuel: salaireFixe ? Number(salaireFixe) : null,
        // quota saisi en heures a l'ecran, stocke en minutes
        quotaHeuresMensuelMin: quota ? Math.round(Number(quota) * 60) : null,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      redirect("/admin/professeurs?erreur=matricule_existe");
    }
    throw e;
  }

  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "CREATION_PROFESSEUR",
    tableConcernee: "professeurs",
    idEnregistrement: professeur.id,
    nouvelleValeur: `${professeur.matricule} ${professeur.nom} ${professeur.prenom}`,
  });

  revalidatePath("/admin/professeurs");
  redirect("/admin/professeurs?succes=cree");
}

export async function desactiverProfesseur(professeurId: number) {
  const session = await exigerRole(["ADMIN"]);
  await prisma.professeur.update({ where: { id: professeurId }, data: { actif: false } });
  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "DESACTIVATION_PROFESSEUR",
    tableConcernee: "professeurs",
    idEnregistrement: professeurId,
  });
  revalidatePath("/admin/professeurs");
  redirect("/admin/professeurs?succes=desactive");
}

export async function modifierProfesseur(professeurId: number, formData: FormData) {
  const session = await exigerRole(["ADMIN"]);

  const avant = await prisma.professeur.findUniqueOrThrow({ where: { id: professeurId } });
  const statut = String(formData.get("statut"));
  const salaireFixe = formData.get("salaireFixeMensuel");
  const quota = formData.get("quotaHeuresMensuel");
  const matiereId = formData.get("matiereId");

  // Meme regle qu'a la creation (voir creerProfesseur) - cas le plus
  // frequent en pratique : un Permanent cree via l'enregistrement en masse
  // (sans ces champs, voir FormulaireMasse) puis jamais complete ici.
  if (statut === "PERMANENT" && (!salaireFixe || Number(salaireFixe) <= 0 || !quota || Number(quota) <= 0)) {
    redirect(`/admin/professeurs/${professeurId}?erreur=permanent_incomplet`);
  }

  const apres = await prisma.professeur.update({
    where: { id: professeurId },
    data: {
      nom: String(formData.get("nom")).trim(),
      prenom: String(formData.get("prenom")).trim(),
      telephone: String(formData.get("telephone") ?? "").trim() || null,
      email: String(formData.get("email") ?? "").trim() || null,
      statut: statut as "PERMANENT" | "VACATAIRE",
      tauxHoraireSpecifique: formData.get("tauxHoraireSpecifique") ? Number(formData.get("tauxHoraireSpecifique")) : null,
      salaireFixeMensuel: salaireFixe ? Number(salaireFixe) : null,
      quotaHeuresMensuelMin: quota ? Math.round(Number(quota) * 60) : null,
      matiereId: matiereId ? Number(matiereId) : null,
    },
  });

  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "MODIFICATION_PROFESSEUR",
    tableConcernee: "professeurs",
    idEnregistrement: professeurId,
    ancienneValeur: JSON.stringify({ nom: avant.nom, prenom: avant.prenom, statut: avant.statut, telephone: avant.telephone, email: avant.email }),
    nouvelleValeur: JSON.stringify({ nom: apres.nom, prenom: apres.prenom, statut: apres.statut, telephone: apres.telephone, email: apres.email }),
  });

  revalidatePath("/admin/professeurs");
  redirect("/admin/professeurs?succes=modifie");
}

export async function reactiverProfesseur(professeurId: number) {
  const session = await exigerRole(["ADMIN"]);
  await prisma.professeur.update({ where: { id: professeurId }, data: { actif: true } });
  await enregistrerAudit({
    utilisateurId: session.userId,
    action: "REACTIVATION_PROFESSEUR",
    tableConcernee: "professeurs",
    idEnregistrement: professeurId,
  });
  revalidatePath("/admin/professeurs");
  redirect("/admin/professeurs?succes=reactive");
}
