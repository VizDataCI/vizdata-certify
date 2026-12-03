<?php
/* Reprise d'un certificat perdu : le rétablir avec le jeton de son QR code.
 *
 * Ce que ce fichier répare
 * ------------------------
 * Un certificat peut quitter la base alors que son document, lui, circule :
 * il a été téléchargé, imprimé, publié. Le 2 décembre 2026, c'est arrivé une
 * fois : une ligne et sa titulaire ont disparu du fichier de base, et le QR
 * code déjà publié s'est mis à répondre « introuvable », qui est le pire
 * verdict qu'un registre puisse rendre sur un certificat authentique.
 *
 * Tout ce qu'il faut pour rétablir un tel certificat se lit sur le document
 * lui-même, jusqu'à son jeton public, qui se relit dans le QR code. C'est la
 * pièce qui compte : rétabli à l'identique, le document en circulation
 * redevient vérifiable sans que son titulaire ait à republier quoi que ce
 * soit.
 *
 * Pourquoi un fichier à part, et non une route
 * --------------------------------------------
 * C'est une reprise de données, pas une fonction du registre. Elle ne doit
 * exister que le temps d'un geste : ce fichier se dépose, s'exécute une fois,
 * et se retire au déploiement suivant. Une route, elle, resterait.
 *
 * Pourquoi les éléments arrivent par le CORPS de la requête
 * ---------------------------------------------------------
 * Ils nomment une personne : prénom, nom, adresse électronique. Écrits dans ce
 * fichier, ils entreraient dans le dépôt, qui se clone et se pousse, et dont
 * l'historique ne s'effacerait plus. Passés dans l'adresse, ils entreraient
 * dans le journal d'accès du serveur, où ils resteraient des mois. Le corps
 * d'une requête POST en HTTPS ne va, lui, qu'à la base à laquelle il est
 * destiné. C'est pour cette seule raison que ce fichier ne s'ouvre pas d'un
 * clic.
 *
 * Ce qui le rend sûr
 * ------------------
 *  - Il exige une SESSION D'ADMINISTRATEUR, le même cookie que l'interface.
 *    Aucun jeton, aucun secret ne dort donc dans ce fichier.
 *  - Il ne fait RIEN sans « confirme: true ». Sans ce drapeau, il exécute
 *    pourtant le travail en entier, puis défait tout : l'aperçu n'est pas une
 *    simulation, c'est la vraie opération, annulée. La référence montrée est
 *    celle que la base produirait réellement.
 *  - Tout passe par les fonctions éprouvées du registre, qui journalisent et
 *    respectent les clés étrangères. La seule écriture directe est une
 *    colonne : le jeton public, que nulle route ne permet de fixer, et pour
 *    une bonne raison, puisqu'il est l'identité du document.
 *  - Il CONTRÔLE que la référence produite est bien celle imprimée sur le
 *    document. Le numéro se recalcule en max + 1 par programme : si une autre
 *    délivrance a eu lieu depuis la perte, il a glissé. Le fichier refuse
 *    alors tout, plutôt que de faire circuler deux documents différents sous
 *    la même référence.
 *  - Il est rejouable : si le certificat est déjà là, il le dit et s'arrête.
 *
 * Usage, connecté comme administrateur, depuis la console du navigateur sur
 * le site lui-même :
 *
 *     await fetch('/api/reprise.php', {
 *       method: 'POST',
 *       credentials: 'include',
 *       headers: { 'Content-Type': 'application/json' },
 *       body: JSON.stringify({
 *         reference:   'VIZ-ANNEE-PROGRAMME-000000',
 *         jeton:       'le jeton lu dans le QR code du document',
 *         date:        '2026-12-02',
 *         duree:       6,
 *         nature:      'COMPETENCES',
 *         email:       '...', prenom: '...', nom: '...',
 *         domaine:     { code: 'DOMAINE', name: 'Domaine' },
 *         programme:   { code: 'PROGRAMME', name: "l'intitulé imprimé sur le document" },
 *         competences: ['...', '...'],
 *         confirme:    false,
 *       }),
 *     }).then(r => r.text()).then(console.log);
 */

declare(strict_types=1);

ini_set('display_errors', '0');
error_reporting(E_ALL);
header('Content-Type: text/plain; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

require __DIR__ . '/config.php';
require __DIR__ . '/lib/Base.php';
require __DIR__ . '/lib/Autorisations.php';
require __DIR__ . '/lib/Comptes.php';
require __DIR__ . '/lib/Registre.php';

/* Marqueur d'annulation de l'aperçu. Ce n'est pas une erreur : c'est la façon
   de défaire un travail qui a réussi, pour le montrer sans l'appliquer. */
final class ApercuSeulement extends RuntimeException
{
}

$journal = [];
$dit = function (string $ligne = ''): void {
    echo $ligne . "\n";
};

/** Un champ obligatoire du corps, non vide, ou un refus qui le nomme. */
function exige(array $corps, string $cle): string
{
    $valeur = trim((string) ($corps[$cle] ?? ''));
    if ($valeur === '') {
        throw new Refus(400, "Le champ « $cle » manque, ou il est vide.");
    }
    return $valeur;
}

/** Un couple code + intitulé, pour le domaine et le programme. */
function exigeCouple(array $corps, string $cle): array
{
    $valeur = $corps[$cle] ?? null;
    if (!is_array($valeur)) {
        throw new Refus(400, "Le champ « $cle » doit porter { code, name }.");
    }
    return ['code' => exige($valeur, 'code'), 'name' => exige($valeur, 'name')];
}

try {
    $acteur = Comptes::sessionDepuisSecret($_COOKIE['vz_session'] ?? null);
    Autorisations::exigerAdmin($acteur);

    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        http_response_code(405);
        $dit('Cette reprise se demande en POST, avec les éléments du document dans le corps JSON.');
        $dit("Les noms d'une personne n'ont rien à faire dans une adresse : le journal d'accès du");
        $dit('serveur les garderait des mois. Le mode d\'emploi est en tête de ce fichier.');
        exit;
    }

    $corps = json_decode((string) file_get_contents('php://input'), true);
    if (!is_array($corps)) {
        throw new Refus(400, 'Corps JSON attendu.');
    }

    /* --- ce que portait le document, et rien d'autre ----------------------- */
    $reference   = exige($corps, 'reference');
    $jeton       = exige($corps, 'jeton');
    $date        = exige($corps, 'date');
    $email       = exige($corps, 'email');
    $prenom      = exige($corps, 'prenom');
    $nom         = exige($corps, 'nom');
    $domaine     = exigeCouple($corps, 'domaine');
    $programme   = exigeCouple($corps, 'programme');
    $nature      = trim((string) ($corps['nature'] ?? 'COMPETENCES')) ?: 'COMPETENCES';
    $duree       = isset($corps['duree']) ? (int) $corps['duree'] : null;
    $competences = array_values(array_filter(array_map(
        fn ($n): string => trim((string) $n),
        is_array($corps['competences'] ?? null) ? $corps['competences'] : []
    ), fn (string $n): bool => $n !== ''));
    $confirme    = ($corps['confirme'] ?? false) === true;

    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        throw new Refus(400, 'La date de délivrance s\'écrit AAAA-MM-JJ.');
    }

    $dit('REPRISE DU CERTIFICAT ' . $reference);
    $dit($confirme ? 'Mode : APPLIQUER' : 'Mode : APERÇU, rien ne sera écrit');
    $dit('Par   : ' . $acteur['first_name'] . ' ' . $acteur['last_name']);
    $dit();

    /* --- déjà fait ? ------------------------------------------------------- */
    /* C'est le JETON qui identifie le certificat, pas la référence. La
       distinction n'est pas théorique : la référence se recalcule en max + 1,
       donc une nouvelle délivrance sur le même programme a pu la prendre
       depuis la perte. Chercher « référence OU jeton » annoncerait alors
       « rien à faire » devant le certificat de quelqu'un d'autre, et c'est
       exactement le genre de bonne nouvelle qui coûte cher. */
    $notre = Base::un('select id, reference, public_token from certificates where public_token = ?', [$jeton]);
    if ($notre !== null) {
        $dit('Rien à faire : le registre porte déjà ce certificat.');
        $dit('  référence : ' . $notre['reference']);
        $dit('  jeton     : ' . $notre['public_token'] . '  (celui du QR code publié)');
        $dit();
        $dit($notre['reference'] === $reference
            ? 'Référence et jeton sont ceux du document publié : il est vérifiable par les deux chemins.'
            : 'ATTENTION : la référence diffère de celle imprimée. Le QR fonctionne, la saisie de la référence non.');
        exit;
    }

    $usurpee = Base::un(
        'select c.id, c.reference, c.public_token, c.created_at, c.issue_date,
                u.first_name, u.last_name, u.email
           from certificates c join users u on u.id = c.user_id
          where c.reference = ? collate nocase',
        [$reference]
    );
    if ($usurpee !== null) {
        http_response_code(409);
        $dit('REFUSÉ, et c\'est important : la référence du document publié appartient à un AUTRE certificat.');
        $dit();
        $dit('  référence  : ' . $usurpee['reference']);
        $dit('  titulaire  : ' . $usurpee['first_name'] . ' ' . $usurpee['last_name'] . ' <' . $usurpee['email'] . '>');
        $dit('  délivré le : ' . $usurpee['issue_date'] . ', écrit le ' . $usurpee['created_at']);
        $dit('  son jeton  : ' . $usurpee['public_token'] . ' (le QR publié porte ' . $jeton . ')');
        $dit();
        $dit('Le numéro se recalcule en max + 1 : il a été repris par une délivrance postérieure à la perte.');
        $dit('Deux documents différents porteraient donc le même numéro, et celui qui circule désignerait');
        $dit('désormais quelqu\'un d\'autre. Rien n\'a été écrit : il faut d\'abord décider lequel des deux');
        $dit('garde cette référence.');
        exit;
    }

    Base::transaction(function () use (
        &$journal, $acteur, $confirme, $reference, $jeton, $date, $email, $prenom,
        $nom, $domaine, $programme, $nature, $duree, $competences
    ) {
        /* --- le domaine ---------------------------------------------------- */
        $d = Base::un('select * from certification_domains where code = ? collate nocase', [$domaine['code']]);
        if ($d === null) {
            $d = Registre::creerDomaine($acteur, $domaine);
            $journal[] = 'domaine CRÉÉ       : ' . $d['code'] . ' (' . $d['name'] . ')';
        } else {
            $journal[] = 'domaine en place   : ' . $d['code'] . ' (' . $d['name'] . ')';
        }

        /* --- le programme -------------------------------------------------- */
        $p = Base::un('select * from certificate_types where code = ? collate nocase', [$programme['code']]);
        if ($p === null) {
            $p = Registre::creerProgramme($acteur, $programme + array_filter([
                'domain_id'        => $d['id'],
                'default_duration' => $duree,
            ], fn ($v): bool => $v !== null));
            $journal[] = 'programme CRÉÉ     : ' . $p['code'] . ' (' . $p['name'] . ')';
        } else {
            $journal[] = 'programme en place : ' . $p['code'] . ' (' . $p['name'] . ')';
            /* L'intitulé est imprimé sur le document : s'il diffère, la reprise
               produirait un certificat qui ne dit pas la même chose que celui
               qui circule. On le signale sans rien changer au catalogue. */
            if (trim((string) $p['name']) !== $programme['name']) {
                $journal[] = '  ATTENTION : l\'intitulé en base diffère de celui imprimé sur le document.';
                $journal[] = '              base     : ' . $p['name'];
                $journal[] = '              document : ' . $programme['name'];
            }
        }

        /* --- les compétences ----------------------------------------------- */
        $ids = [];
        foreach ($competences as $nomCompetence) {
            $ligne = Base::un('select * from skills where name = ? collate nocase', [$nomCompetence]);
            if ($ligne === null) {
                $ligne = Registre::creerCompetence($acteur, ['name' => $nomCompetence]);
                $journal[] = 'compétence CRÉÉE   : ' . $nomCompetence;
            } else {
                $journal[] = 'compétence en place: ' . $nomCompetence;
            }
            $ids[] = $ligne['id'];
        }

        /* --- le titulaire --------------------------------------------------- */
        $resultat = Registre::creerTitulaire($acteur, [
            'email' => $email, 'first_name' => $prenom, 'last_name' => $nom, 'role' => 'CERTIFIED',
        ]);
        $titulaire = $resultat['titulaire'];
        $journal[] = ($resultat['existe'] ? 'titulaire en place : ' : 'titulaire CRÉÉ     : ')
            . $titulaire['first_name'] . ' ' . $titulaire['last_name'] . ' <' . $titulaire['email'] . '>';
        $journal[] = '  identifiant public : ' . ($titulaire['username'] ?? '');

        /* --- le certificat -------------------------------------------------- */
        $certificat = Registre::creerCertificat($acteur, array_filter([
            'certificate_type_id' => $p['id'],
            'user_id'             => $titulaire['id'],
            'issue_date'          => $date,
            'kind'                => $nature,
            'duration'            => $duree,
            'skills'              => $ids,
        ], fn ($v): bool => $v !== null));

        /* Le contrôle qui justifie tout le reste : la référence que la base
           vient de produire doit être celle imprimée sur le document. */
        if ($certificat['reference'] !== $reference) {
            throw new Refus(409, sprintf(
                "La base a produit « %s » là où le document publié porte « %s ». Un autre certificat du "
                . "programme %s a donc été délivré depuis la perte, et le numéro a glissé. Rien n'a été écrit : "
                . "rétablir ce certificat sous une autre référence ferait circuler deux documents différents "
                . "sous le même numéro.",
                (string) $certificat['reference'],
                $reference,
                $programme['code']
            ));
        }

        /* --- le jeton du QR code publié ------------------------------------- */
        /* La seule écriture directe de ce fichier. Aucune route ne fixe le
           jeton public, et c'est juste : il est l'identité du document. Ici,
           c'est précisément ce qu'on répare. */
        Base::ecrire('update certificates set public_token = ? where id = ?', [$jeton, $certificat['id']]);

        $journal[] = 'certificat CRÉÉ    : ' . $certificat['reference'] . ', délivré le ' . $certificat['issue_date'];
        $journal[] = '  jeton rétabli    : ' . $jeton . '  (celui du QR code publié)';

        /* Le registre doit porter la vérité de ce qui vient de se passer : non
           pas « un certificat a été délivré aujourd'hui », mais « un certificat
           du 2 décembre a été rétabli après avoir disparu de la base ». */
        Registre::journaliser($acteur, 'CERTIFICATE_REPRIS', [
            'entiteId' => $certificat['id'],
            'valeur'   => $reference . ' (délivré le ' . $date . ', rétabli après disparition de la base)',
        ]);

        if (!$confirme) {
            throw new ApercuSeulement('aperçu');
        }
    });

    foreach ($journal as $l) {
        $dit($l);
    }
    $dit();
    $dit('APPLIQUÉ. Contrôlez tout de suite ces deux adresses :');
    $dit('  ' . Config::SITE_URL . '/verifier/' . $jeton);
    $dit('  ' . Config::SITE_URL . '/verifier?reference=' . $reference);
    $dit();
    $dit('Puis RETIREZ ce fichier du serveur, au prochain déploiement.');
    $dit("Le titulaire n'a reçu aucun courrier : son invitation se renvoie depuis l'écran Titulaires.");
} catch (ApercuSeulement) {
    foreach ($journal as $l) {
        $dit($l);
    }
    $dit();
    $dit('APERÇU seulement : tout a été défait, la base est intacte.');
    $dit('Pour appliquer : renvoyez la même requête avec « confirme: true ».');
} catch (Refus $e) {
    http_response_code($e->getCode() ?: 400);
    $dit('REFUSÉ : ' . $e->getMessage());
    $dit();
    $dit("Rien n'a été écrit.");
} catch (Throwable $e) {
    http_response_code(500);
    error_log('[certify] reprise : ' . $e->getMessage());
    $dit('ÉCHEC : ' . $e->getMessage());
    $dit();
    $dit("Rien n'a été écrit : la transaction a été défaite en entier.");
}
