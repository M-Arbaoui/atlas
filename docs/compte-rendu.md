# VoIP : SIP et WebRTC, du protocole à la mise en oeuvre

*Brouillon de travail. Les sections 1 à 5 et 7 à 8 sont rédigées. La section 6
(TP SIP) est un emplacement réservé : elle sera remplie à partir du compte rendu
de manipulation et de la capture Wireshark, aucune mesure n'y est inventée.*

## 1. Objectif

Ce rapport traite de la voix sur IP sous deux angles complémentaires. Le premier
est SIP, le protocole de signalisation historique des opérateurs et des
PBX. Le second est WebRTC, l'ensemble de normes qui permet à un navigateur de
transporter de l'audio sans installer de logiciel. La question posée est simple :
qu'est-ce qui change, dans la signalisation, dans le transport et dans les
contraintes réseau, quand on passe de l'un à l'autre ? La réponse s'appuie sur
une application réelle, ATLAS, dont l'architecture et les mesures sont décrites
en section 5.

## 2. SIP

SIP (Session Initiation Protocol, RFC 3261) est un protocole de signalisation
textuel, inspiré de HTTP. Il ne transporte pas la voix : il établit, modifie et
termine des sessions, dont le contenu est décrit par SDP.

Un appel typique se déroule ainsi. Le terminal s'enregistre auprès d'un
registrar avec REGISTER, ce qui associe une adresse logique (AOR, par exemple
`sip:yasmine@domaine`) à une adresse de contact joignable. L'appelant envoie
ensuite INVITE, qui contient une proposition SDP (codecs, adresses, ports RTP).
Le serveur, souvent un proxy, route la requête vers le terminal appelé. Celui-ci
répond 180 Ringing, puis 200 OK avec sa propre description SDP. L'appelant
confirme par ACK. La conversation RTP commence. Elle se termine par BYE.

Deux points structurent SIP. D'abord, la signalisation est séparée du média :
SIP peut traverser des proxys et des redirections, tandis que le flux RTP suit
son propre chemin. Ensuite, le réseau est supposé coopératif : le terminal
appelé est joignable parce qu'il s'est enregistré, et l'acheminement repose sur
des serveurs identifiés. C'est ce qui rend SIP robuste chez un opérateur et
fragile derrière un NAT domestique, où l'adresse annoncée dans le SDP n'est pas
celle que le correspondant peut atteindre. Les parades existent (STUN, ICE,
TURN sont d'ailleurs nés dans cet écosystème), mais elles ne font pas partie du
protocole de base.

Le média lui-même est transporté par RTP (RFC 3550), sur UDP le plus souvent :
numéro de séquence, horodatage, identifiant de source, plus un rapport de
qualité périodique (RTCP) qui remonte perte, gigue et délai aller-retour.
SRTP ajoute le chiffrement et l'authentification. TLS protège la signalisation.
Dans un déploiement SIP sérieux, ces trois briques sont attendues, mais elles
sont optionnelles dans la norme.

## 3. WebRTC

WebRTC n'est pas un protocole unique mais un ensemble de normes coordonnées
(RFC 8825 à 8830 pour le coeur) : `RTCPeerConnection` pour le transport,
`getUserMedia` pour la capture, et un modèle de sécurité obligatoire.

La différence principale avec SIP est l'absence de signalisation normalisée.
WebRTC ne définit pas comment deux pairs se trouvent : il laisse cette partie à
l'application. C'est un choix assumé, qui permet d'utiliser n'importe quel
canal (WebSocket, HTTP, messagerie existante) pour échanger deux objets SDP et
des candidats ICE. Le corollaire est qu'il n'existe pas d'équivalent du
registrar : la présence doit être construite par l'application.

Le réseau est traité comme hostile. ICE (Interactive Connectivity Establishment)
teste en parallèle toutes les paires d'adresses possibles, locales, réflexives
(obtenues par STUN) et relayées (obtenues par TURN), puis retient la meilleure
qui fonctionne. Deux pairs derrière des NAT symétriques n'ont aucune route
directe : tout le trafic passe alors par le relais TURN, avec un coût de bande
passante et de latence. Ce n'est pas un défaut de WebRTC, c'est le prix de
l'absence d'infrastructure coopérative.

Le média reprend la famille RTP, mais dans un profil imposé : SRTP avec des clés
négociées par DTLS, donc chiffrement obligatoire, sans possibilité de le
désactiver. Le contrôle de congestion est également obligatoire (Google
Congestion Control, transport-cc) : le débit s'adapte en continu au réseau
mesuré. Opus est le codec vocal de référence, avec un débit qui va de 6 à
510 kbit/s et une adaptation rapide.

## 4. SIP et WebRTC, point par point

| Aspect | SIP | WebRTC |
| --- | --- | --- |
| Signalisation | Normalisée (RFC 3261), texte | Non normalisée, laissée à l'application |
| Découverte du correspondant | Registrar, ENUM, DNS SRV | Aucune : présence gérée par l'application |
| Description de session | SDP | SDP (offre/réponse, avec extensions) |
| Traversée de NAT | Hors du protocole de base, par extensions | Coeur du protocole (ICE, STUN, TURN) |
| Transport média | RTP sur UDP | SRTP sur UDP, ou TCP, obligatoire |
| Chiffrement | Optionnel (TLS, SRTP) | Obligatoire (DTLS-SRTP) |
| Contrôle de congestion | RTCP, selon mise en oeuvre | Obligatoire et continu |
| Codecs vocaux | G.711, G.729, Opus selon équipement | Opus principalement |
| Interopérabilité | Très large entre équipements | Limitée aux navigateurs et passerelles |
| Modèle de déploiement | Serveurs identifiés (proxy, registrar) | Pair à pair, avec relais en secours |

Les deux familles partagent SDP et la lignée RTP, ce qui rend les passerelles
possibles : un serveur comme Asterisk ou Janus traduit SIP d'un côté et WebRTC
de l'autre. C'est précisément l'objet du TP de la section 6.

## 5. ATLAS : une application WebRTC mesurée

ATLAS est une application de salons vocaux dans le navigateur, écrite sans
framework : une page statique et un petit serveur Node qui sert les fichiers,
relaie la signalisation WebSocket et publie la configuration ICE. Aucun média
ne traverse le serveur, sauf quand le relais TURN est nécessaire.

La signalisation tient en sept messages : `join`, `joined`, `peer-joined`,
`offer`, `answer`, `signal` (candidats ICE), `leave`. Les personnes déjà
présentes proposent, le nouvel arrivant répond, ce qui supprime toute collision
d'offres à l'entrée. Les collisions restantes (redémarrage ICE simultané,
microphone activé des deux côtés) sont résolues par négociation parfaite : pour
chaque paire, un côté est poli et cède en annulant sa propre offre, l'autre
l'emporte.

Trois mécanismes assurent la continuité. Un redémarrage ICE est tenté quand une
paire échoue. Une coupure réseau ne renvoie pas l'utilisateur à l'écran
d'accueil : l'écran d'appel reste affiché, un bandeau discret signale la
reconnexion, le socket réessaie avec un délai croissant et la salle est
réinvestie automatiquement. Quitter, en revanche, est définitif.

Les mesures relevées sur le déploiement public, avec deux navigateurs sur la
même machine puis en réseau local, donnent : Opus à 24 à 25 kbit/s par flux dans
chaque sens, aller-retour de 2 à 5 ms, gigue de 1 à 2 ms, aucune perte. Le
chemin retenu est direct en UDP. Avec un relais TURN imposé, trois candidats
relayés sont obtenus (UDP, TCP et TLS sur le port 443), ce qui confirme qu'un
appel peut aboutir sans route directe. Une salle à huit participants abaisse le
plafond d'émission à 16 kbit/s par flux, soit 12 à 13 kbit/s mesurés, parce que
chaque participant porte alors sept flux montants. Quatre participants ont été
vérifiés de bout en bout ; huit ne l'ont pas été dans des conditions fiables, et
cette limite est assumée plutôt que masquée.

## 6. TP SIP : manipulation et capture

*Emplacement réservé. Cette section sera remplie à partir de la manipulation
réelle : installation d'Asterisk, création de deux extensions, enregistrement de
deux softphones, appel entre les deux, puis capture Wireshark.*

Matériel et versions utilisés : à compléter.

| Étape observée | Ce que la capture doit montrer | Résultat mesuré |
| --- | --- | --- |
| Enregistrement des deux postes | REGISTER puis 200 OK, durée de validité | |
| Établissement de l'appel | INVITE, 100 Trying, 180 Ringing, 200 OK, ACK | |
| Négociation du média | SDP offert et accepté, codec retenu, ports RTP | |
| Flux audio | Paquets RTP, cadence, taille, numéro de séquence | |
| Qualité | Perte, gigue, délai aller-retour (RTCP) | |
| Fin d'appel | BYE puis 200 OK | |

Aucune valeur n'est renseignée avant la capture. Les cellules vides sont
volontaires.

## 7. Conclusion

SIP et WebRTC répondent à la même question, établir une conversation vocale,
avec deux philosophies opposées. SIP fait confiance à une infrastructure
identifiée et normalise la signalisation ; WebRTC fait confiance au navigateur
et laisse la signalisation à l'application, en échange d'une traversée de NAT
obligatoire et d'un chiffrement imposé. Les deux reposent sur SDP et sur la
famille RTP, ce qui explique que des passerelles existent et que les deux mondes
cohabitent en pratique.

Pour ATLAS, le choix de WebRTC s'impose : aucun logiciel à installer, un lien
suffit. Le prix est un serveur de signalisation à écrire soi-même et un relais
TURN à financer dès que les réseaux deviennent hostiles. Le TP de la section 6
montre l'autre bout de la chaîne : ce que devient un appel quand la
signalisation est normalisée et que l'infrastructure est maîtrisée.

## 8. Annexes

- Dépôt du projet : https://github.com/M-Arbaoui/atlas
- Application déployée : https://atlas-qh9o.onrender.com
- Diagrammes : `docs/diagrams/media-path.svg` et `docs/diagrams/signalling.svg`
- Contrat d'intégration avec l'application de messagerie : `docs/integration-contract.md`
- Capture Wireshark du TP : à ajouter avec la section 6
