/* Règles métier du certificat.
 *
 * effectiveStatus porte le principe central du produit : le statut n'est pas
 * stocké, il est calculé, et la même règle existe côté base dans
 * effective_status(). Les deux doivent rester d'accord.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { effectiveStatus, nextReference, partageCertifies, slugify, STATUS_META } from "../src/lib/certificates.js";

const jours = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

test("un certificat sans expiration reste valide", () => {
  assert.equal(effectiveStatus({ status: "ACTIVE", expiry_date: null }), "ACTIVE");
});

test("un certificat dont l'échéance est passée bascule seul en expiré", () => {
  assert.equal(effectiveStatus({ status: "ACTIVE", expiry_date: jours(-1) }), "EXPIRED");
});

test("une échéance à venir laisse le certificat valide", () => {
  assert.equal(effectiveStatus({ status: "ACTIVE", expiry_date: jours(30) }), "ACTIVE");
});

test("une révocation prime sur la date", () => {
  assert.equal(effectiveStatus({ status: "REVOKED", expiry_date: jours(365) }), "REVOKED");
  assert.equal(effectiveStatus({ status: "CANCELLED", expiry_date: jours(-365) }), "CANCELLED");
});

test("chaque statut possible a un libellé et une couleur", () => {
  for (const statut of ["ACTIVE", "EXPIRED", "REVOKED", "CANCELLED"]) {
    assert.ok(STATUS_META[statut]?.label, `libellé manquant pour ${statut}`);
    assert.ok(STATUS_META[statut]?.tone, `couleur manquante pour ${statut}`);
  }
});

test("la numérotation suit le format VIZ-ANNÉE-CODE-NUMÉRO", () => {
  assert.equal(nextReference([], "EXCEL", 2026), "VIZ-2026-EXCEL-000001");
});

test("la numérotation reprend après le plus grand numéro existant", () => {
  const registre = [
    { reference: "VIZ-2026-EXCEL-000001" },
    { reference: "VIZ-2026-EXCEL-000009" },
    { reference: "VIZ-2026-EXCEL-000004" },
  ];
  assert.equal(nextReference(registre, "EXCEL", 2026), "VIZ-2026-EXCEL-000010");
});

test("chaque couple code / année a sa propre suite", () => {
  const registre = [{ reference: "VIZ-2026-EXCEL-000007" }, { reference: "VIZ-2025-PBI-000003" }];
  assert.equal(nextReference(registre, "PBI", 2026), "VIZ-2026-PBI-000001");
  assert.equal(nextReference(registre, "EXCEL", 2025), "VIZ-2025-EXCEL-000001");
});

test("l'identifiant public retire accents, majuscules et ponctuation", () => {
  assert.equal(slugify("Awa DIALLO"), "awa-diallo");
  assert.equal(slugify("Serge N'GUESSAN"), "serge-n-guessan");
  assert.equal(slugify("  Mariam   TOURÉ  "), "mariam-toure");
  assert.equal(slugify("Fabrice BOH"), "fabrice-boh");
});

/* --- inscrits et certifiés ---------------------------------------------------
   Le tableau de bord annonçait autant de certifiés qu'il comptait de comptes.
   C'est la mesure qu'un registre ne peut pas se permettre de gonfler. */

const INSCRITS = [
  { id: "u1", role: "CERTIFIED" },
  { id: "u2", role: "CERTIFIED" },
  { id: "u3", role: "CERTIFIED" },
  { id: "admin", role: "ADMIN" },
];

test("un titulaire inscrit sans certification n'est pas compté certifié", () => {
  const r = partageCertifies(INSCRITS, [{ user_id: "u1", status: "ACTIVE" }]);
  assert.equal(r.inscrits, 3);
  assert.equal(r.certifies, 1);
  assert.equal(r.sansCertification, 2);
});

test("un certificat révoqué ne certifie plus personne", () => {
  const r = partageCertifies(INSCRITS, [
    { user_id: "u1", status: "ACTIVE" },
    { user_id: "u2", status: "REVOKED" },
  ]);
  assert.equal(r.certifies, 1);
  assert.equal(r.sansCertification, 2);
});

test("un certificat échu ne certifie plus non plus", () => {
  const r = partageCertifies(INSCRITS, [{ user_id: "u1", status: "ACTIVE", expiry_date: jours(-1) }]);
  assert.equal(r.certifies, 0);
});

test("deux certificats pour une même personne ne font qu'un certifié", () => {
  const r = partageCertifies(INSCRITS, [
    { user_id: "u1", status: "ACTIVE" },
    { user_id: "u1", status: "ACTIVE" },
  ]);
  assert.equal(r.certifies, 1);
});

test("un certificat détenu par un administrateur ne grossit pas les titulaires", () => {
  const r = partageCertifies(INSCRITS, [{ user_id: "admin", status: "ACTIVE" }]);
  assert.equal(r.inscrits, 3);
  assert.equal(r.certifies, 0);
});
