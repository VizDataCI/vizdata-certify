/* Tableau de bord : piloter, pas contempler.
 *
 * Les indicateurs répondent à une période choisie, et pas seulement au total
 * depuis l'ouverture du registre : « combien de certifications ce mois-ci »
 * est la question qu'on se pose, « combien depuis toujours » celle qu'on
 * regarde une fois.
 *
 * Tout ce qui est affiché vient du registre. Aucun chiffre n'est inventé pour
 * remplir une carte : quand une période ne contient rien, la carte affiche
 * zéro et le graphique le dit. Un tableau de bord qui embellit ne sert plus à
 * décider.
 *
 * Les répartitions par domaine et par programme sont calculées côté client, à
 * partir du registre déjà chargé. Une agrégation côté base serait plus
 * économe, mais imposerait un aller-retour de plus à chaque changement de
 * période, et le registre d'un organisme de formation se compte en milliers de
 * lignes, pas en millions.
 */

import { useMemo, useState } from "react";
import { effectiveStatus, partageCertifies } from "../../lib/certificates.js";
import { fmtShort } from "../../lib/dates.js";
import { peut } from "../../lib/permissions.js";
import { monthlySeries } from "../../lib/series.js";
import { Badge, BarChart, Stat, Vide } from "../../ui/primitives.jsx";
import {
  IconeCertificats, IconeCertifies, IconeVerification,
  IconeRevoquer, IconeAuthentique, IconeHistorique,
  IconePlus, IconeInfo, IconeDroite, IconeStats, IconeDate, IconeAlerte,
} from "../../ui/icones.jsx";

const PERIODES = [
  { cle: "30", label: "30 derniers jours", jours: 30 },
  { cle: "90", label: "90 derniers jours", jours: 90 },
  { cle: "365", label: "12 derniers mois", jours: 365 },
  { cle: "tout", label: "Depuis l'ouverture", jours: null },
  { cle: "perso", label: "Période personnalisée", jours: null },
];

const FILTRE_INITIAL = { periode: "30", du: "", au: "" };

function AdminDashboard(p) {
  /* Deux états plutôt qu'un : ce qui est saisi, et ce qui est appliqué. Sans
     cette séparation, choisir une date de début recalculerait tout le tableau
     avant que la date de fin ne soit saisie, et les chiffres sauteraient sous
     les yeux pendant la saisie. C'est « Appliquer » qui décide. */
  const [saisie, setSaisie] = useState(FILTRE_INITIAL);
  const [filtre, setFiltre] = useState(FILTRE_INITIAL);
  const choisie = PERIODES.find((x) => x.cle === filtre.periode) || PERIODES[0];
  const perso = saisie.periode === "perso";

  const { depuis, jusqu } = useMemo(() => {
    if (filtre.periode === "perso") {
      return {
        depuis: filtre.du ? new Date(filtre.du + "T00:00:00") : null,
        jusqu: filtre.au ? new Date(filtre.au + "T23:59:59") : null,
      };
    }
    if (!choisie.jours) return { depuis: null, jusqu: null };
    const d = new Date();
    d.setDate(d.getDate() - choisie.jours);
    return { depuis: d, jusqu: null };
  }, [filtre, choisie]);

  /* Le libellé qui accompagne les chiffres : il doit dire ce qu'on regarde,
     sans quoi « 2 » ne veut rien dire. */
  const libellePeriode = filtre.periode === "perso"
    ? [filtre.du && "du " + fmtShort(filtre.du), filtre.au && "au " + fmtShort(filtre.au)].filter(Boolean).join(" ") || "sans borne de date"
    : choisie.label.toLowerCase();

  const dansLaPeriode = (valeur) => {
    if (!depuis && !jusqu) return true;
    if (!valeur) return false;
    const d = new Date(valeur);
    if (depuis && d < depuis) return false;
    if (jusqu && d > jusqu) return false;
    return true;
  };

  const certs = p.db.certificates;
  const titulaires = (p.db.users || []).filter((u) => u.role === "CERTIFIED");
  const domaines = p.db.domains || [];
  const programmes = p.db.types || [];

  /* Une seule fonction décide de l'appartenance à la période, bornes comprises.
     Les trois comptages passent par elle : trois conditions écrites à la main
     finissaient par diverger. */
  const borne = Boolean(depuis || jusqu);
  const surPeriode = certs.filter((c) => dansLaPeriode(c.issue_date));
  const verifsPeriode = (p.db.verifications || []).filter((v) => dansLaPeriode(v.verified_at)).length;

  const par = (s) => certs.filter((c) => effectiveStatus(c) === s).length;

  /* Inscrits et certifiés sont deux chiffres, pas un. La règle est dans
     lib/certificates.js : l'écran des statistiques s'en sert aussi. */
  const { certifies, sansCertification } = partageCertifies(p.db.users, certs);

  /* Répartitions. La jauge mesure la période choisie, mais le total depuis
     l'ouverture reste affiché à côté : filtrer sur la date de délivrance
     faisait disparaître des programmes entiers du tableau de bord dès qu'on
     enregistrait des certifications anciennes, et l'écran donnait alors
     l'impression de ne pas s'être mis à jour. Un programme qui a produit des
     certifications ne disparaît plus : il montre zéro sur la période, et dit
     combien il en a produit en tout. */
  const parDomaine = domaines
    .map((d) => ({
      nom: d.name,
      n: surPeriode.filter((c) => p.typeOf(c).domain_id === d.id).length,
      total: certs.filter((c) => p.typeOf(c).domain_id === d.id).length,
    }))
    .filter((x) => x.total > 0)
    .sort((a, b) => b.n - a.n || b.total - a.total);

  const parProgramme = programmes
    .map((t) => ({
      nom: t.name,
      code: t.code,
      n: surPeriode.filter((c) => c.certificate_type_id === t.id).length,
      total: certs.filter((c) => c.certificate_type_id === t.id).length,
    }))
    .filter((x) => x.total > 0)
    .sort((a, b) => b.n - a.n || b.total - a.total)
    .slice(0, 8);

  const maxDomaine = Math.max(1, ...parDomaine.map((x) => x.n));
  const maxProgramme = Math.max(1, ...parProgramme.map((x) => x.n));

  const recents = [...certs]
    .sort((a, b) => new Date(b.created_at || b.issue_date) - new Date(a.created_at || a.issue_date))
    .slice(0, 6);

  const enAttente = titulaires.filter((u) => u.must_change_password).length;
  const notificationsRatees = (p.db.notifications || []).filter((n) => n.status === "FAILED" || n.status === "PENDING").length;
  const journal = (p.db.audit_logs || []).slice(0, 8);

  /* Le compte en cours porte-t-il un second facteur ? L'instantané du registre
     le dit depuis que la colonne y figure. En démonstration, la question n'a
     pas de sens : aucun secret n'est gardé. */
  const moi = (p.db.users || []).find((u) => u.id === p.session?.id);
  const sansDoubleFacteur = p.remote && moi && !moi.totp_actif;

  return (
    <>
      <div className="vz-page-head">
        <div>
          <div className="vz-eyebrow">Vue d'ensemble</div>
          <h1 style={{ marginTop: 8 }}>Tableau de bord</h1>
          <p>Activité du registre, certifications délivrées et consultations publiques.</p>
        </div>
        <div style={{ display: "flex", gap: 9, flexWrap: "wrap", alignItems: "center" }}>
          {peut(p.session, "attribuer_certificats") && (
            <button className="vz-btn vz-btn-accent" onClick={() => p.setModal({ type: "form", c: null })}>
              <IconePlus size={16} />
              Attribuer une certification
            </button>
          )}
        </div>
      </div>

      {/* Barre de filtres, dans la disposition du CRM VIZDATA : chaque champ
          porte son libellé, et rien ne bouge tant qu'on n'a pas appliqué. */}
      <div className="vz-filtrebar">
        <div className="vz-filtrebar-champ">
          <label className="vz-label" htmlFor="vz-periode">
            <IconeDate size={14} /> Période
          </label>
          <select
            id="vz-periode"
            className="vz-select"
            value={saisie.periode}
            onChange={(e) => {
              const v = e.target.value;
              setSaisie((s) => ({ ...s, periode: v }));
              /* Les périodes fixes n'ont rien à saisir : on applique tout de
                 suite, le bouton ne sert qu'aux dates. */
              if (v !== "perso") setFiltre({ periode: v, du: "", au: "" });
            }}
          >
            {PERIODES.map((x) => <option key={x.cle} value={x.cle}>{x.label}</option>)}
          </select>
        </div>
        <div className="vz-filtrebar-champ">
          <label className="vz-label" htmlFor="vz-du">Du</label>
          <input
            id="vz-du" type="date" className="vz-input"
            value={saisie.du} disabled={!perso}
            onChange={(e) => setSaisie((s) => ({ ...s, du: e.target.value }))}
          />
        </div>
        <div className="vz-filtrebar-champ">
          <label className="vz-label" htmlFor="vz-au">Au</label>
          <input
            id="vz-au" type="date" className="vz-input"
            value={saisie.au} disabled={!perso}
            onChange={(e) => setSaisie((s) => ({ ...s, au: e.target.value }))}
          />
        </div>
        <button
          className="vz-btn vz-btn-primary"
          disabled={!perso}
          onClick={() => setFiltre({ ...saisie })}
        >
          Appliquer
        </button>
      </div>

      {/* Un compte d'administration sans second facteur est la clé du registre
          derrière un seul mot de passe. L'avertissement est séparé du bandeau
          d'information et se lit comme un avertissement : il ne disparaît
          qu'une fois la protection activée. */}
      {sansDoubleFacteur && (
        <div className="vz-alert warn" style={{ marginBottom: 18 }}>
          <IconeAlerte size={17} />
          <span>
            Votre compte d'administration n'a pas de validation en deux étapes. Un mot de passe seul
            ouvre le registre entier.{" "}
            {/* L'écran de sécurité est ici, dans l'administration : ce lien
                change d'écran, il ne quitte pas l'espace. Il envoyait sur
                /espace, et l'on croyait à une page cassée. */}
            <button className="vz-linkbtn" style={{ padding: 0 }} onClick={() => p.setPage("securite")}>
              L'activer maintenant
            </button>
          </span>
        </div>
      )}

      {(enAttente > 0 || sansCertification > 0 || notificationsRatees > 0) && (
        <div className="vz-alert info" style={{ marginBottom: 18 }}>
          <IconeInfo size={17} />
          <span>
            {/* Un titulaire inscrit sans certification n'est ni une anomalie
                ni un oubli : c'est un dossier en cours. Mais il doit se voir,
                sinon il se perd dans le total des comptes. */}
            {sansCertification > 0 && (
              <>
                {sansCertification} titulaire{sansCertification > 1 ? "s" : ""} enregistré{sansCertification > 1 ? "s" : ""}
                {" "}n{sansCertification > 1 ? "'ont" : "'a"} aucune certification en vigueur.{" "}
                <button className="vz-linkbtn" style={{ padding: 0 }} onClick={() => p.setPage("certified")}>
                  Voir les titulaires
                </button>{" "}
              </>
            )}
            {enAttente > 0 && (
              <>
                {enAttente} certifié{enAttente > 1 ? "s n'ont" : " n'a"} pas encore activé
                {enAttente > 1 ? " leur" : " son"} compte.{" "}
              </>
            )}
            {notificationsRatees > 0 && (
              <>
                {notificationsRatees} notification{notificationsRatees > 1 ? "s" : ""} n'
                {notificationsRatees > 1 ? "ont" : "a"} pas été remise{notificationsRatees > 1 ? "s" : ""}.{" "}
                <button className="vz-linkbtn" style={{ padding: 0 }} onClick={() => p.setPage("notifications")}>
                  Voir le détail
                </button>
              </>
            )}
          </span>
        </div>
      )}

      {/* Deux couleurs sur six, et elles portent un verdict : vert pour ce
          qui est en vigueur, rouge pour ce qui a été retiré. Les quatre autres
          cartes comptent, elles ne jugent pas : elles sont donc du bleu de
          l'interface. La rangée en portait six différentes, et l'œil n'y
          trouvait plus rien : une couleur qui sert à tout ne signale plus
          rien, c'est la règle même du système. */}
      <div className="vz-grid vz-stats vz-stats-rangee" style={{ marginBottom: 18 }}>
        <Stat
          label="Certifications"
          value={certs.length}
          sub="Délivrées depuis l'ouverture"
          icone={IconeCertificats}
          ton="bleu"
        />
        <Stat
          label={borne ? "Sur la période" : "Sur l'ensemble"}
          value={surPeriode.length}
          sub={libellePeriode}
          icone={IconeStats}
          ton="bleu"
        />
        <Stat
          label="En vigueur"
          value={par("ACTIVE")}
          sub="Vérifiables publiquement"
          icone={IconeAuthentique}
          ton="vert"
        />
        <Stat
          label="Révoquées"
          value={par("REVOKED")}
          sub="Retirées par VIZDATA"
          icone={IconeRevoquer}
          ton="rouge"
        />
        <Stat
          label="Certifiés"
          value={certifies}
          sub={`sur ${titulaires.length} titulaire${titulaires.length > 1 ? "s" : ""} enregistré${titulaires.length > 1 ? "s" : ""}`}
          icone={IconeCertifies}
          ton="bleu"
        />
        <Stat
          label="Vérifications"
          value={verifsPeriode}
          sub={borne ? libellePeriode : "consultations publiques"}
          icone={IconeVerification}
          ton="bleu"
        />
      </div>

      <div className="vz-grid vz-deux">
        <div className="vz-card">
          <div className="vz-card-head">
            <h3>Par domaine</h3>
            <span className="vz-small vz-muted">{libellePeriode}</span>
          </div>
          <div className="vz-card-body">
            {parDomaine.length === 0 ? (
              <div className="vz-empty" style={{ padding: "26px 0" }}>Aucune certification n'a encore été délivrée.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
                {parDomaine.map((x) => (
                  <Jauge key={x.nom} nom={x.nom} n={x.n} total={x.total} borne={borne} max={maxDomaine} couleur="var(--bleu)" />
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="vz-card">
          <div className="vz-card-head">
            <h3>Par programme</h3>
            {/* La période manquait ici alors que le panneau filtrait dessus :
                on lisait « les huit premiers » et l'on croyait voir le
                registre entier. Un panneau qui ne dit pas ce qu'il compte
                finit par être accusé de ne pas se mettre à jour. */}
            <span className="vz-small vz-muted">
              {libellePeriode}{programmes.length > 8 ? " · les huit premiers" : ""}
            </span>
          </div>
          <div className="vz-card-body">
            {parProgramme.length === 0 ? (
              <div className="vz-empty" style={{ padding: "26px 0" }}>Aucune certification n'a encore été délivrée.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
                {parProgramme.map((x) => (
                  /* Même couleur que « Par domaine » : les deux panneaux
                      comptent LA MÊME CHOSE (des certifications délivrées),
                      et les peindre de deux teintes laissait croire à deux
                      mesures différentes posées côte à côte. */
                  <Jauge key={x.code} nom={x.nom} n={x.n} total={x.total} borne={borne} max={maxProgramme} couleur="var(--bleu)" />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="vz-grid vz-deux" style={{ marginTop: 18 }}>
        <div className="vz-card">
          <div className="vz-card-head">
            <h3>Dernières certifications délivrées</h3>
            <button className="vz-linkbtn" onClick={() => p.setPage("certificates")} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              Tout voir <IconeDroite size={14} />
            </button>
          </div>
          {recents.length === 0 ? (
            <Vide icone={IconeCertificats} titre="Aucune certification délivrée">
              Les certifications que vous attribuerez apparaîtront ici, de la plus récente à la plus ancienne.
            </Vide>
          ) : (
            <div className="vz-tablewrap">
              <table className="vz-table">
                <thead><tr><th>Référence</th><th>Certifié</th><th>Statut</th></tr></thead>
                <tbody>
                  {recents.map((c) => {
                    const u = p.userOf(c);
                    return (
                      <tr key={c.id} style={{ cursor: "pointer" }} onClick={() => p.setModal({ type: "detail", c })}>
                        <td className="vz-ref" style={{ color: "var(--bleu)" }}>{c.reference}</td>
                        <td>{u.first_name} {u.last_name}</td>
                        <td><Badge status={effectiveStatus(c)} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="vz-card">
          <div className="vz-card-head">
            <h3>Certifications délivrées par mois</h3>
            <span className="vz-small vz-muted">12 derniers mois</span>
          </div>
          <div className="vz-card-body"><BarChart data={monthlySeries(certs, "issue_date")} /></div>
        </div>
      </div>

      <div className="vz-card" style={{ marginTop: 18 }}>
        <div className="vz-card-head">
          <h3>Activité récente</h3>
          <span className="vz-small vz-muted" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <IconeHistorique size={14} /> Journal des actions
          </span>
        </div>
        {journal.length === 0 ? (
          <Vide icone={IconeHistorique} titre="Le journal est vide">
            Chaque délivrance, révocation ou modification de compte y laisse une trace horodatée.
          </Vide>
        ) : (
          <div className="vz-tablewrap">
            <table className="vz-table">
              <thead><tr><th>Action</th><th>Objet</th><th>Auteur</th><th>Date</th></tr></thead>
              <tbody>
                {journal.map((l) => (
                  <tr key={l.id}>
                    <td><span className="vz-badge bleu">{libelleAction(l.action)}</span></td>
                    <td className="vz-ref vz-small">{typeof l.metadata === "string" ? l.metadata : ""}</td>
                    <td className="vz-small">{l.actor || nomAuteur(p.db.users, l.actor_id)}</td>
                    <td className="vz-small vz-muted">{fmtShort(l.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

/* Le journal stocke des codes : ils sont écrits pour durer, pas pour être lus.
   La table de correspondance les rend en français ; un code inconnu reste
   affiché tel quel plutôt que de disparaître. */
const ACTIONS = {
  /* Le registre PHP écrit CERTIFICATE_CREATED ; le registre local, de son
     côté, écrivait CERTIFICATE_ISSUED. Les deux sont ici, faute de quoi le
     journal affichait le code brut en production. */
  CERTIFICATE_CREATED: "Certification délivrée",
  CERTIFICATE_ISSUED: "Certification délivrée",
  CERTIFICATE_UPDATED: "Certification modifiée",
  CERTIFICATE_REVOKED: "Certification révoquée",
  CERTIFICATE_CANCELLED: "Certification annulée",
  CERTIFICATE_RESTORED: "Certification rétablie",
  /* Reprise de données : un certificat RÉTABLI dans la base après en avoir
     disparu, avec le jeton de son QR code déjà publié. Ce n'est ni une
     délivrance, ni une révocation annulée, et le journal doit le dire tel
     quel : c'est la seule ligne qui témoigne de l'incident. */
  CERTIFICATE_REPRIS: "Certification rétablie après disparition",
  REGISTRE_RESTAURE: "Registre restauré depuis une sauvegarde",
  REGISTRE_EN_RECUL: "ALERTE : le registre a reculé",
  SESSIONS_FERMEES: "Sessions fermées",
  HOLDER_CREATED: "Titulaire créé",
  HOLDER_UPDATED: "Compte modifié",
  ROLE_CHANGED: "Rôle modifié",
  ACCOUNT_DISABLED: "Compte désactivé",
  ACCOUNT_ENABLED: "Compte réactivé",
  EMAIL_CHANGED: "Adresse e-mail modifiée",
  DOMAIN_CREATED: "Domaine créé",
  DOMAIN_UPDATED: "Domaine modifié",
  PROGRAM_CREATED: "Programme créé",
  PROGRAM_UPDATED: "Programme modifié",
  DOUBLE_FACTEUR_RETIRE: "Double facteur retiré",
  SKILL_CREATED: "Compétence ajoutée",
  SKILL_UPDATED: "Compétence renommée",
  CERTIFICATE_VERIFIED: "Certificat vérifié",
  CERTIFICATE_SHARED: "Certificat partagé",
  CERTIFICATE_PRINTED: "Certificat imprimé",
  CERTIFICATE_DOWNLOADED: "Certificat téléchargé",
  INVITATION_SENT: "Invitation envoyée",
  PASSWORD_RESET: "Mot de passe réinitialisé",
  CANDIDATURE_UPDATED: "Candidature mise à jour",
  COHORTE_PUBLISHED: "Cohorte publiée",
  COHORTE_PUBLIEE: "Cohorte publiée",
  COHORTE_SUPPRIMEE: "Cohorte supprimée",
};
const libelleAction = (code) => ACTIONS[code] || code;

/** Le registre distant stocke l'identifiant de l'auteur ; le local, son nom. */
function nomAuteur(users, id) {
  const u = (users || []).find((x) => x.id === id);
  return u ? `${u.first_name} ${u.last_name}` : "Inconnu";
}

/* La jauge mesure la période ; le total depuis l'ouverture l'accompagne dès
   qu'il en diffère. Sans lui, un programme à zéro sur trente jours semblait
   n'avoir jamais rien produit. */
function Jauge({ nom, n, total, max, couleur, borne }) {
  const montrerTotal = borne && total !== undefined && total !== n;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 13.5, marginBottom: 7 }}>
        <span style={{ fontWeight: 500 }}>{nom}</span>
        <span className="vz-nums vz-muted" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
          {n}
          {montrerTotal && (
            <span className="vz-small" style={{ fontWeight: 500, marginLeft: 6 }}>sur {total} au total</span>
          )}
        </span>
      </div>
      <div className="vz-jauge"><div style={{ width: `${(n / max) * 100}%`, background: couleur }} /></div>
    </div>
  );
}

export { AdminDashboard };
