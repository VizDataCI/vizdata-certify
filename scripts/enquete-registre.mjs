/* Que contenait le registre, et à quel moment a-t-il cessé de le contenir ?
 *
 * Pourquoi cet outil existe
 * -------------------------
 * Le 2 décembre 2026, un certificat et son titulaire ont disparu du registre
 * sans laisser une ligne au journal. Or l'application ne sait pas supprimer un
 * certificat : il n'existe aucun « delete from certificates » dans le code, et
 * la clé étrangère du titulaire est en RESTRICT. Deux lignes qui s'en vont
 * AVEC leur trace au journal ne sont donc pas le résultat d'un geste dans
 * l'interface : c'est le FICHIER de base qui a changé sous l'application.
 *
 * Ce qui permet de le démontrer, ce sont les sauvegardes quotidiennes : une
 * trentaine de photographies datées du même registre. Les comparer deux à deux
 * dit l'heure à laquelle les lignes ont disparu, et rend leur contenu exact,
 * donc la matière pour les rétablir.
 *
 * Ce que l'outil ne fait pas
 * --------------------------
 * Il n'écrit RIEN. Chaque base est ouverte en lecture seule, parce qu'ouvrir
 * en écriture une base accompagnée d'un journal -wal suffit à la modifier, et
 * qu'on ne modifie pas une pièce à conviction. Il ne restaure pas non plus :
 * une restauration ramène le registre entier en arrière et efface au passage
 * tout ce qui a été fait depuis. Rétablir deux lignes ne demande pas cela.
 *
 * Usage
 * -----
 *   node scripts/enquete-registre.mjs <dossier ou fichiers...> [--cle-fichier <chemin>]
 *
 * Le dossier est celui des sauvegardes rapatriées du serveur. Donnez-lui aussi
 * la base vivante (certify.db) : elle est alors traitée comme la dernière
 * photographie, et c'est contre elle que se mesure ce qui manque.
 *
 * --cle-fichier désigne un fichier contenant la clé de chiffrement des
 * sauvegardes (SAUVEGARDE_CLE de config.php). Un fichier, et non un argument :
 * une clé passée sur la ligne de commande reste dans l'historique du terminal.
 */

import { DatabaseSync } from "node:sqlite";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

const MAGIE = "VIZDATA-SAUVEGARDE-2\n";
const MAGIE_V1 = "VIZDATA-SAUVEGARDE-1\n";

/* --- lecture des arguments -------------------------------------------------- */

const args = process.argv.slice(2);
let cheminCle = null;
const cibles = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--cle-fichier") {
    cheminCle = args[++i];
  } else {
    cibles.push(args[i]);
  }
}

if (cibles.length === 0) {
  console.error("Usage : node scripts/enquete-registre.mjs <dossier ou fichiers...> [--cle-fichier <chemin>]");
  process.exit(2);
}

const cle = cheminCle ? readFileSync(cheminCle, "utf8").trim() : "";

/* Un dossier est développé en fichiers ; le reste est pris tel quel. */
const fichiers = [];
for (const cible of cibles) {
  if (statSync(cible).isDirectory()) {
    for (const nom of readdirSync(cible)) {
      if (/\.db(\.chiffre)?$/.test(nom)) fichiers.push(join(cible, nom));
    }
  } else {
    fichiers.push(cible);
  }
}

/* --- déchiffrement, en mémoire --------------------------------------------- */

/* Même format que api/lib/Chiffrement.php : magie, itérations sur 4 octets en
   grand-boutien, sel, iv, marque d'authentification, puis les données. */
function dechiffrer(octets, motDePasse) {
  const tete = octets.subarray(0, MAGIE.length).toString("latin1");
  if (tete === MAGIE_V1) {
    throw new Error("sauvegarde au format 1 (ancien serveur Node), dérivation scrypt : hors de portée de cet outil");
  }
  if (tete !== MAGIE) throw new Error("ce fichier n'est pas une sauvegarde chiffrée VIZDATA");
  if (motDePasse === "") throw new Error("sauvegarde chiffrée : passez --cle-fichier");

  let p = MAGIE.length;
  const iterations = octets.readUInt32BE(p); p += 4;
  const sel = octets.subarray(p, p + 16); p += 16;
  const iv = octets.subarray(p, p + 12); p += 12;
  const marque = octets.subarray(p, p + 16); p += 16;
  const donnees = octets.subarray(p);

  const derivee = pbkdf2Sync(motDePasse, sel, iterations, 32, "sha512");
  const dechiffreur = createDecipheriv("aes-256-gcm", derivee, iv);
  dechiffreur.setAuthTag(marque);
  try {
    return Buffer.concat([dechiffreur.update(donnees), dechiffreur.final()]);
  } catch {
    /* GCM ne distingue pas la mauvaise clé du fichier altéré : on ne tranche
       pas à sa place. */
    throw new Error("déchiffrement refusé : clé incorrecte, ou fichier altéré depuis sa création");
  }
}

/* --- inventaire d'une base -------------------------------------------------- */

const tempo = mkdtempSync(join(tmpdir(), "vz-enquete-"));
const aNettoyer = [];

function ouvrir(chemin) {
  let aLire = chemin;
  const octets = readFileSync(chemin);
  if (octets.subarray(0, 8).toString("latin1") === "VIZDATA-") {
    const clair = dechiffrer(octets, cle);
    /* node:sqlite veut un fichier : le clair est posé dans un dossier
       temporaire, et retiré à la fin, quoi qu'il arrive. */
    aLire = join(tempo, basename(chemin) + ".clair.db");
    writeFileSync(aLire, clair, { mode: 0o600 });
    aNettoyer.push(aLire);
  }
  return new DatabaseSync(aLire, { readOnly: true });
}

function inventaire(chemin) {
  const db = ouvrir(chemin);
  try {
    const un = (sql) => db.prepare(sql).get();
    const tous = (sql) => db.prepare(sql).all();
    const compte = (t) => Number(un(`select count(*) n from ${t}`).n);

    const certificats = tous(
      `select c.id, c.reference, c.status, c.issue_date, c.created_at,
              u.email holder_email, u.first_name, u.last_name,
              t.name programme, t.code programme_code
         from certificates c
         join users u on u.id = c.user_id
         left join certificate_types t on t.id = c.certificate_type_id
        order by c.created_at`
    );
    const comptes = tous("select id, email, first_name, last_name, role, created_at from users order by created_at");
    const journal = tous("select id, action, entity_type, entity_id, metadata, actor_name, created_at from audit_logs order by id");

    return {
      chemin,
      nom: basename(chemin),
      modifie: statSync(chemin).mtime.toISOString(),
      comptes,
      certificats,
      journal,
      resume: {
        comptes: comptes.length,
        certificats: certificats.length,
        programmes: compte("certificate_types"),
        journal: journal.length,
        verifications: compte("verifications"),
        dernierJournal: journal.length ? journal[journal.length - 1].created_at : null,
      },
    };
  } finally {
    db.close();
  }
}

/* --- déroulé ---------------------------------------------------------------- */

const photos = [];
for (const f of fichiers) {
  try {
    photos.push(inventaire(f));
  } catch (e) {
    console.log(`  ${basename(f)} : ILLISIBLE, ${e.message}`);
  }
}

/* L'ordre est celui de la PRISE de vue, et non celui du contenu.
 *
 * La distinction est tout l'intérêt de l'outil. Classer par contenu rangerait
 * une base revenue en arrière à sa place d'origine, et la perte deviendrait
 * invisible : c'est justement une photographie récente dont le contenu est
 * ancien que l'on cherche. La date de prise de vue est dans le nom du fichier,
 * que la sauvegarde horodate elle-même ; la base vivante, elle, passe en
 * dernier, parce qu'elle est l'état d'aujourd'hui quoi qu'elle contienne. */
function priseDeVue(nom) {
  const s = nom.match(/^certify-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})\./);
  if (s) return `${s[1]}-${s[2]}-${s[3]}T${s[4]}:${s[5]}`;
  const r = nom.match(/^avant-restauration-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\./);
  if (r) return `${r[1]}-${r[2]}-${r[3]}T${r[4]}:${r[5]}:${r[6]}`;
  return "9999";                       // la base vivante, et tout nom inconnu
}

photos.sort((a, b) => priseDeVue(a.nom).localeCompare(priseDeVue(b.nom)));

console.log("\n  PHOTOGRAPHIES DU REGISTRE, dans l'ordre où elles ont été prises\n");
console.log("  fichier                             comptes  certifs  journal  dernière écriture qu'elle porte");
for (const p of photos) {
  const r = p.resume;
  console.log(
    `  ${p.nom.padEnd(34)}  ${String(r.comptes).padStart(7)}  ${String(r.certificats).padStart(7)}` +
      `  ${String(r.journal).padStart(7)}  ${r.dernierJournal ?? "aucune"}`
  );
}

/* --- ce qui a disparu d'une photographie à la suivante ---------------------- */

let regressions = 0;
for (let i = 1; i < photos.length; i++) {
  const avant = photos[i - 1];
  const apres = photos[i];

  const refsApres = new Set(apres.certificats.map((c) => c.reference));
  const mailsApres = new Set(apres.comptes.map((u) => u.email));
  const journalApres = new Set(apres.journal.map((l) => l.id));

  const certificatsPerdus = avant.certificats.filter((c) => !refsApres.has(c.reference));
  const comptesPerdus = avant.comptes.filter((u) => !mailsApres.has(u.email));
  const journalPerdu = avant.journal.filter((l) => !journalApres.has(l.id));

  if (certificatsPerdus.length === 0 && comptesPerdus.length === 0 && journalPerdu.length === 0) continue;

  regressions++;
  console.log(`\n  ─ PERTE entre « ${avant.nom} » et « ${apres.nom} » ─`);
  console.log(`    la première contient tout jusqu'à ${avant.resume.dernierJournal}`);
  console.log(`    la seconde s'arrête à            ${apres.resume.dernierJournal}`);

  for (const c of certificatsPerdus) {
    console.log(
      `\n    CERTIFICAT PERDU  ${c.reference}  (${c.status})` +
        `\n      titulaire  : ${c.first_name} ${c.last_name} <${c.holder_email}>` +
        `\n      programme  : ${c.programme_code ?? "?"} ${c.programme ?? ""}` +
        `\n      délivré le : ${c.issue_date}   écrit le : ${c.created_at}` +
        `\n      identifiant: ${c.id}`
    );
  }
  for (const u of comptesPerdus) {
    console.log(`    TITULAIRE PERDU   ${u.first_name} ${u.last_name} <${u.email}> (${u.role}, créé le ${u.created_at})`);
  }
  if (journalPerdu.length) {
    console.log(`    ${journalPerdu.length} ligne(s) de journal effacée(s), dont :`);
    for (const l of journalPerdu.slice(-8)) {
      /* Le journal range la référence ou l'adresse sous « valeur » : c'est
         elle qu'on lit, le reste des métadonnées n'apprend rien ici. */
      let valeur = l.metadata;
      try { valeur = JSON.parse(l.metadata)?.valeur ?? ""; } catch { /* laissé tel quel */ }
      console.log(`      ${l.created_at}  ${l.action.padEnd(20)} ${valeur}  (par ${l.actor_name})`);
    }
  }
}

for (const f of aNettoyer) rmSync(f, { force: true });
rmSync(tempo, { recursive: true, force: true });

console.log(
  regressions === 0
    ? "\n  Aucune régression : chaque photographie contient tout ce que portait la précédente.\n"
    : `\n  ${regressions} régression(s). Une photographie qui perd ce que portait la précédente ne s'explique` +
        " pas par l'application : le fichier de base a été remplacé par une copie plus ancienne.\n"
);
