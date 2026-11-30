// The recipient's screens in five languages. The page is written in English;
// on an invitation page, text that exactly matches an entry below is shown in
// the chosen language instead. Addresses, codes and amounts are never touched.
// French and Swahili by Claude; Hausa and Yoruba by Claude, to be checked by a
// native speaker.
export const LANGS = { en: "English", fr: "Français", sw: "Kiswahili", ha: "Hausa", yo: "Yorùbá" };
const ORDER = ["fr", "sw", "ha", "yo"];

// English: [French, Swahili, Hausa, Yoruba]
const WORDS = {
  "Verify number": ["Vérifier le numéro", "Thibitisha namba", "Tabbatar da lamba", "Jẹ́rìísí nọ́ńbà"],
  "Set up wallet": ["Créer le portefeuille", "Andaa pochi", "Shirya walat", "Ṣètò àpò owó"],
  Collect: ["Encaisser", "Pokea", "Karɓa", "Gbà á"],
  "(complete)": ["(terminé)", "(imekamilika)", "(an kammala)", "(ó ti parí)"],
  "A payment for you.": ["Un paiement pour vous.", "Malipo kwa ajili yako.", "Akwai kuɗi da aka aiko maka.", "Owó kan ti dé fún ọ."],
  "This is a public demo payment. The code appears on this page instead of going to a phone. Everything else is the real flow on Diana.": [
    "Ceci est un paiement de démonstration public. Le code s’affiche sur cette page au lieu d’être envoyé sur un téléphone. Tout le reste est le vrai parcours sur Diana.",
    "Haya ni malipo ya majaribio ya umma. Msimbo unaonekana kwenye ukurasa huu badala ya kutumwa kwa simu. Kila kitu kingine ni mchakato halisi kwenye Diana.",
    "Wannan biyan gwaji ne na jama’a. Lambar sirrin tana bayyana a wannan shafi maimakon a tura ta zuwa waya. Sauran duka ainihin tsarin ne a kan Diana.",
    "Owó àpẹẹrẹ fún gbogbo ènìyàn ni èyí. Kóòdù náà hàn lójú ìwé yìí dípò kí wọ́n fi ránṣẹ́ sí fóònù. Gbogbo ìyókù jẹ́ ìlànà gidi lórí Diana.",
  ],
  "Verify your number and collect into your own wallet.": [
    "Vérifiez votre numéro et encaissez sur votre propre portefeuille.",
    "Thibitisha namba yako na upokee kwenye pochi yako mwenyewe.",
    "Tabbatar da lambarka, ka karɓi kuɗin a walat ɗinka.",
    "Jẹ́rìísí nọ́ńbà rẹ kí o sì gba owó náà sínú àpò owó tìrẹ.",
  ],
  "Verify with a code": ["Vérifier avec un code", "Thibitisha kwa msimbo", "Tabbatar da lambar sirri", "Jẹ́rìísí pẹ̀lú kóòdù"],
  "Verify your phone number": ["Vérifiez votre numéro de téléphone", "Thibitisha namba yako ya simu", "Tabbatar da lambar wayarka", "Jẹ́rìísí nọ́ńbà fóònù rẹ"],
  "Enter the six-digit code. If it is not shown, request another.": [
    "Saisissez le code à six chiffres. S’il ne s’affiche pas, demandez-en un autre.",
    "Weka msimbo wa tarakimu sita. Usipouona, omba mwingine.",
    "Shigar da lambar sirri mai lambobi shida. Idan ba ta bayyana ba, nemi wata.",
    "Tẹ kóòdù oní-nọ́ńbà mẹ́fà. Tí kò bá hàn, béèrè fún òmíràn.",
  ],
  "Enter the six-digit code from your latest message.": [
    "Saisissez le code à six chiffres de votre dernier message.",
    "Weka msimbo wa tarakimu sita kutoka ujumbe wako wa mwisho.",
    "Shigar da lambar sirri mai lambobi shida daga saƙonka na ƙarshe.",
    "Tẹ kóòdù oní-nọ́ńbà mẹ́fà láti inú àtẹ̀jíṣẹ́ tó dé kẹ́yìn.",
  ],
  "Request a new code to continue.": ["Demandez un nouveau code pour continuer.", "Omba msimbo mpya ili kuendelea.", "Nemi sabuwar lambar sirri don ci gaba.", "Béèrè kóòdù tuntun láti tẹ̀síwájú."],
  "Get a six-digit code.": ["Obtenez un code à six chiffres.", "Pata msimbo wa tarakimu sita.", "Karɓi lambar sirri mai lambobi shida.", "Gba kóòdù oní-nọ́ńbà mẹ́fà."],
  "Request a six-digit code for the number on the invitation.": [
    "Demandez un code à six chiffres pour le numéro de l’invitation.",
    "Omba msimbo wa tarakimu sita kwa namba iliyo kwenye mwaliko.",
    "Nemi lambar sirri mai lambobi shida don lambar da ke cikin gayyatar.",
    "Béèrè kóòdù oní-nọ́ńbà mẹ́fà fún nọ́ńbà tó wà nínú ìpè náà.",
  ],
  "Shown here instead of an SMS": ["Affiché ici au lieu d’un SMS", "Imeonyeshwa hapa badala ya SMS", "An nuna a nan maimakon SMS", "Ó hàn níbí dípò SMS"],
  "Your Clainova code is": ["Votre code Clainova est", "Msimbo wako wa Clainova ni", "Lambar sirrinka ta Clainova ita ce", "Kóòdù Clainova rẹ ni"],
  ". Don’t share it with anyone.": [". Ne le partagez avec personne.", ". Usimpe mtu yeyote.", ". Kada ka nuna wa kowa.", ". Má ṣe fi han ẹnikẹ́ni."],
  "Verification code": ["Code de vérification", "Msimbo wa uthibitisho", "Lambar tabbatarwa", "Kóòdù ìjẹ́rìísí"],
  "Verify code": ["Vérifier le code", "Thibitisha msimbo", "Tabbatar da lambar", "Jẹ́rìísí kóòdù"],
  "Request another code": ["Demander un autre code", "Omba msimbo mwingine", "Nemi wata lambar sirri", "Béèrè kóòdù mìíràn"],
  "Your wallet on this device": ["Votre portefeuille sur cet appareil", "Pochi yako kwenye kifaa hiki", "Walat ɗinka a wannan na'ura", "Àpamọ́wọ́ rẹ lórí ẹ̀rọ yìí"],
  "Copy address": ["Copier l’adresse", "Nakili anwani", "Kwafi adireshi", "Daakọ àdírẹ́sì"],
  "Collect into another address": ["Encaisser vers une autre adresse", "Pokea kwenye anwani nyingine", "Karɓa zuwa wani adireshi", "Gbà á sí àdírẹ́sì mìíràn"],
  "Your stream": ["Votre versement progressif", "Malipo yako ya taratibu", "Biyan ka na sannu-sannu", "Ìsanwó rẹ díẹ̀díẹ̀"],
  "Withdraw what has vested": ["Retirer la part acquise", "Toa kiasi kilichokamilika", "Cire abin da ya cika", "Gba ìpín tí ó ti tó"],
  "Your Pocket": ["Votre Pocket", "Pocket yako", "Pocket ɗinka", "Pocket rẹ"],
  "Send from Pocket": ["Envoyer depuis le Pocket", "Tuma kutoka Pocket", "Aika daga Pocket", "Fi ránṣẹ́ láti Pocket"],
  "Holds": ["Contient", "Ina", "Yana riƙe da", "Ó ní"],
  "Daily limit": ["Plafond quotidien", "Kikomo cha kila siku", "Iyakar kowace rana", "Òpin ojoojúmọ́"],
  "Left today": ["Restant aujourd’hui", "Kilichobaki leo", "Abin da ya rage yau", "Èyí tó kù lónìí"],
  "Send to": ["Envoyer à", "Tuma kwa", "Aika zuwa", "Fi ránṣẹ́ sí"],
  "Payout address": ["Adresse de paiement", "Anwani ya malipo", "Adireshin biya", "Àdírẹ́sì ìsanwó"],
  "Paid into": ["Versé sur", "Imelipwa kwenye", "An biya zuwa", "A san sí"],
  "Send it by WhatsApp": ["L’envoyer par WhatsApp", "Itume kwa WhatsApp", "Aiko ta WhatsApp", "Fi ránṣẹ́ lórí WhatsApp"],
  "Get it on Telegram": ["Le recevoir sur Telegram", "Ipate kwenye Telegram", "Karɓe ta Telegram", "Gbà á lórí Telegram"],
  "Get verification code": ["Obtenir le code", "Pata msimbo wa uthibitisho", "Karɓi lambar tabbatarwa", "Gba kóòdù ìjẹ́rìísí"],
  "Your code expired. Request a new one to continue.": [
    "Votre code a expiré. Demandez-en un nouveau pour continuer.",
    "Msimbo wako umeisha muda. Omba mpya ili kuendelea.",
    "Lambar sirrinka ta ƙare. Nemi sabuwa don ci gaba.",
    "Kóòdù rẹ ti dópin. Béèrè tuntun láti tẹ̀síwájú.",
  ],
  "Code verified": ["Code vérifié", "Msimbo umethibitishwa", "An tabbatar da lambar", "A ti jẹ́rìísí kóòdù"],
  "Your testnet wallet": ["Votre portefeuille de test", "Pochi yako ya majaribio", "Walat ɗinka na gwaji", "Àpò owó ìdánwò rẹ"],
  "Save encrypted backup": ["Enregistrer une sauvegarde chiffrée", "Hifadhi nakala iliyosimbwa", "Ajiye kwafin ajiya mai ɓoye", "Fi ẹ̀dà ààbò tí a pa láṣìírí pamọ́"],
  "Unlock your wallet": ["Déverrouillez votre portefeuille", "Fungua pochi yako", "Buɗe walat ɗinka", "Ṣí àpò owó rẹ"],
  "Set up your wallet": ["Créez votre portefeuille", "Andaa pochi yako", "Shirya walat ɗinka", "Ṣètò àpò owó rẹ"],
  "Enter the password you chose for this wallet on this device.": [
    "Saisissez le mot de passe choisi pour ce portefeuille sur cet appareil.",
    "Weka nenosiri ulilochagua kwa pochi hii kwenye kifaa hiki.",
    "Shigar da kalmar sirrin da ka zaɓa don wannan walat a wannan na’ura.",
    "Tẹ ọ̀rọ̀ aṣínà tí o yàn fún àpò owó yìí lórí ẹ̀rọ yìí.",
  ],
  "We create your wallet for you, with a new post-quantum key. This password locks it on this device and on its backup file. Nobody can reset it, so keep it somewhere safe.": [
    "Nous créons votre portefeuille pour vous, avec une nouvelle clé post-quantique. Ce mot de passe le verrouille sur cet appareil et dans son fichier de sauvegarde. Personne ne peut le réinitialiser : gardez-le en lieu sûr.",
    "Tunakutengenezea pochi yako, ikiwa na ufunguo mpya unaostahimili kompyuta za kwanta. Nenosiri hili linaifunga kwenye kifaa hiki na kwenye faili lake la nakala. Hakuna anayeweza kulibadilisha, kwa hiyo litunze mahali salama.",
    "Mu ne muke ƙirƙiro maka walat, da sabon maɓalli mai jure wa kwamfutar quantum. Wannan kalmar sirri tana kulle shi a wannan na’ura da kuma a fayil ɗin ajiyarsa. Babu wanda zai iya sake saita ta, don haka ka ajiye ta a wuri mai aminci.",
    "A ó ṣẹ̀dá àpò owó rẹ fún ọ, pẹ̀lú kọ́kọ́rọ́ tuntun tí kọ̀ǹpútà quantum kò lè fọ́. Ọ̀rọ̀ aṣínà yìí ló tì í pa lórí ẹ̀rọ yìí àti nínú fáìlì ẹ̀dà ààbò rẹ̀. Kò sí ẹni tó lè tún un ṣe, nítorí náà pa á mọ́ sí ibi ààbò.",
  ],
  "Wallet password": ["Mot de passe du portefeuille", "Nenosiri la pochi", "Kalmar sirrin walat", "Ọ̀rọ̀ aṣínà àpò owó"],
  "Create a password": ["Créez un mot de passe", "Unda nenosiri", "Ƙirƙiri kalmar sirri", "Ṣẹ̀dá ọ̀rọ̀ aṣínà"],
  "Type it again": ["Saisissez-le à nouveau", "Iandike tena", "Sake rubuta ta", "Tún un tẹ̀"],
  "Show password": ["Afficher le mot de passe", "Onyesha nenosiri", "Nuna kalmar sirri", "Fi ọ̀rọ̀ aṣínà hàn"],
  "Unlock wallet": ["Déverrouiller", "Fungua pochi", "Buɗe walat", "Ṣí àpò owó"],
  "Create my wallet": ["Créer mon portefeuille", "Unda pochi yangu", "Ƙirƙiri walat ɗina", "Ṣẹ̀dá àpò owó mi"],
  "More wallet options": ["Plus d’options", "Chaguo zaidi za pochi", "Ƙarin zaɓuɓɓukan walat", "Àwọn àṣàyàn mìíràn"],
  "Restore an encrypted Clainova backup": ["Restaurer une sauvegarde Clainova chiffrée", "Rejesha nakala ya Clainova iliyosimbwa", "Maido da kwafin ajiyar Clainova mai ɓoye", "Dá ẹ̀dà ààbò Clainova padà"],
  "Connect QoreX account": ["Connecter un compte QoreX", "Unganisha akaunti ya QoreX", "Haɗa asusun QoreX", "So àkọọ́lẹ̀ QoreX pọ̀"],
  "Restore wallet": ["Restaurer le portefeuille", "Rejesha pochi", "Maido da walat", "Dá àpò owó padà"],
  "Backup password": ["Mot de passe de la sauvegarde", "Nenosiri la nakala", "Kalmar sirrin ajiya", "Ọ̀rọ̀ aṣínà ẹ̀dà ààbò"],
  "Use at least 10 characters.": ["Utilisez au moins 10 caractères.", "Tumia angalau herufi 10.", "Yi amfani da aƙalla haruffa 10.", "Lo ó kéré tán àmì 10."],
  "The two passwords don't match.": ["Les deux mots de passe ne correspondent pas.", "Manenosiri mawili hayalingani.", "Kalmomin sirrin biyu ba su yi daidai ba.", "Ọ̀rọ̀ aṣínà méjèèjì kò bára mu."],
  "Restoring your wallet…": ["Restauration de votre portefeuille…", "Inarejesha pochi yako…", "Ana maido da walat ɗinka…", "À ń dá àpò owó rẹ padà…"],
  "Unlocking your wallet…": ["Déverrouillage du portefeuille…", "Inafungua pochi yako…", "Ana buɗe walat ɗinka…", "À ń ṣí àpò owó rẹ…"],
  "Creating your wallet…": ["Création de votre portefeuille…", "Inaunda pochi yako…", "Ana ƙirƙirar walat ɗinka…", "À ń ṣẹ̀dá àpò owó rẹ…"],
  "Your key is registered the first time. Collecting is then one transaction signed with it, so no window is opened. Clainova sends this wallet the test QOR for these fees when you collect.": [
    "Votre clé est enregistrée la première fois. L’encaissement est ensuite une seule transaction signée avec elle, sans ouvrir de fenêtre. Clainova envoie à ce portefeuille les QOR de test pour ces frais quand vous encaissez.",
    "Ufunguo wako husajiliwa mara ya kwanza. Kupokea ni muamala mmoja uliotiwa sahihi nao, kwa hiyo hakuna dirisha linalofunguliwa. Clainova hutuma kwa pochi hii QOR za majaribio za ada hizi unapopokea.",
    "Ana yin rijistar maɓallinka a karon farko. Daga nan karɓar kuɗi ma’amala ɗaya ce da aka sa hannu da shi, don haka ba a buɗe wata taga. Clainova tana tura wa wannan walat QOR na gwaji don waɗannan kuɗaɗen aiki idan ka karɓa.",
    "A forúkọ kọ́kọ́rọ́ rẹ sílẹ̀ ní ìgbà àkọ́kọ́. Gbígba owó á wá jẹ́ ìdúnàádúrà kan tí a fi í buwọ́ lù, kò sí fèrèsé tí a ṣí. Clainova á fi QOR ìdánwò ránṣẹ́ sí àpò owó yìí fún owó iṣẹ́ náà nígbà tí o bá gbà á.",
  ],
  "Verify number again": ["Vérifier à nouveau le numéro", "Thibitisha namba tena", "Sake tabbatar da lamba", "Tún jẹ́rìísí nọ́ńbà"],
  "Approve collection": ["Approuver l’encaissement", "Idhinisha kupokea", "Amince da karɓa", "Fọwọ́ sí gbígbà"],
  Receive: ["Recevoir", "Pokea", "Karɓa", "Gbà"],
  Wallet: ["Portefeuille", "Pochi", "Walat", "Àpò owó"],
  Network: ["Réseau", "Mtandao", "Hanyar sadarwa", "Nẹ́tíwọ̀ọ̀kì"],
  Fees: ["Frais", "Ada", "Kuɗin aiki", "Owó iṣẹ́"],
  "About 0.15 test QOR, sent to you first": [
    "Environ 0,15 test QOR, envoyés d’abord",
    "Takriban 0.15 test QOR, utatumiwa kwanza",
    "Kusan 0.15 test QOR, za a fara turo maka",
    "Nǹkan bí 0.15 test QOR, a ó kọ́kọ́ fi ránṣẹ́ sí ọ",
  ],
  "Approve and collect": ["Approuver et encaisser", "Idhinisha na upokee", "Amince ka karɓa", "Fọwọ́ sí kí o gbà á"],
  "Sending test QOR for your setup fees…": ["Envoi des test QOR pour vos frais…", "Inatuma test QOR kwa ada zako…", "Ana turo test QOR don kuɗin aiki…", "À ń fi test QOR ránṣẹ́ fún owó iṣẹ́ rẹ…"],
  "Registering your post-quantum key…": ["Enregistrement de votre clé post-quantique…", "Inasajili ufunguo wako…", "Ana yin rijistar maɓallinka…", "À ń forúkọ kọ́kọ́rọ́ rẹ sílẹ̀…"],
  "Collecting in one post-quantum transaction…": ["Encaissement en une seule transaction…", "Inapokea kwa muamala mmoja…", "Ana karɓa a cikin ma’amala ɗaya…", "À ń gbà á nínú ìdúnàádúrà kan…"],
  "Payment slip": ["Bordereau de paiement", "Stakabadhi ya malipo", "Takardar biya", "Ìwé ìsanwó"],
  "Ready to collect": ["Prêt à encaisser", "Tayari kupokelewa", "A shirye don karɓa", "Ó ṣetán fún gbígbà"],
  Collected: ["Encaissé", "Imepokelewa", "An karɓa", "A ti gbà á"],
  Expired: ["Expiré", "Muda umeisha", "Ya ƙare", "Ó ti dópin"],
  Refunded: ["Remboursé", "Imerejeshwa", "An mayar", "A ti dá a padà"],
  "Awaiting deposit": ["En attente de dépôt", "Inasubiri amana", "Ana jiran ajiya", "Ó ń dúró de ìfowópamọ́"],
  Recipient: ["Destinataire", "Mpokeaji", "Mai karɓa", "Olùgbà"],
  "Collect by": ["À encaisser avant le", "Pokea kabla ya", "Karɓa kafin", "Gbà á ṣáájú"],
  Reference: ["Référence", "Kumbukumbu", "Lambar shaida", "Ìtọ́kasí"],
  "Payment collected.": ["Paiement encaissé.", "Malipo yamepokelewa.", "An karɓi kuɗin.", "A ti gba owó náà."],
  "The payment belongs to the wallet on this receipt.": [
    "Le paiement appartient au portefeuille indiqué sur ce reçu.",
    "Malipo ni mali ya pochi iliyo kwenye stakabadhi hii.",
    "Kuɗin na walat ɗin da ke kan wannan rasit ne.",
    "Owó náà jẹ́ ti àpò owó tó wà lórí ìwé-ẹ̀rí yìí.",
  ],
  "Collection receipt": ["Reçu d’encaissement", "Stakabadhi ya kupokea", "Rasit ɗin karɓa", "Ìwé-ẹ̀rí gbígbà"],
  Received: ["Reçu", "Umepokea", "An karɓa", "Tí a gbà"],
  "Since invitation opened": ["Depuis l’ouverture de l’invitation", "Tangu mwaliko ufunguliwe", "Tun lokacin da aka buɗe gayyatar", "Láti ìgbà tí a ṣí ìpè náà"],
  "Send from this wallet": ["Envoyer depuis ce portefeuille", "Tuma kutoka pochi hii", "Tura daga wannan walat", "Fi ránṣẹ́ láti àpò owó yìí"],
  "Destination wallet": ["Portefeuille de destination", "Pochi ya kupokea", "Walat ɗin da za a tura", "Àpò owó tí a ó fi ránṣẹ́ sí"],
  "Amount in test fUSD": ["Montant en test fUSD", "Kiasi kwa test fUSD", "Adadi a test fUSD", "Iye ní test fUSD"],
  "Review transfer": ["Vérifier le transfert", "Kagua uhamisho", "Duba turawa", "Ṣàyẹ̀wò ìfiránṣẹ́"],
  "Confirm transfer": ["Confirmer le transfert", "Thibitisha uhamisho", "Tabbatar da turawa", "Jẹ́rìísí ìfiránṣẹ́"],
  To: ["À", "Kwa", "Zuwa", "Sí"],
  Amount: ["Montant", "Kiasi", "Adadi", "Iye"],
  "Send transfer": ["Envoyer", "Tuma", "Tura", "Fi ránṣẹ́"],
  "Transfer confirmed.": ["Transfert confirmé.", "Uhamisho umethibitishwa.", "An tabbatar da turawa.", "A ti jẹ́rìísí ìfiránṣẹ́."],
  "Expired.": ["Expiré.", "Muda umeisha.", "Ya ƙare.", "Ó ti dópin."],
  "Refunded.": ["Remboursé.", "Imerejeshwa.", "An mayar.", "A ti dá a padà."],
  "Awaiting deposit.": ["En attente de dépôt.", "Inasubiri amana.", "Ana jiran ajiya.", "Ó ń dúró de ìfowópamọ́."],
  "The organiser can now recover the funds.": [
    "L’organisateur peut maintenant récupérer les fonds.",
    "Mwandaaji sasa anaweza kurejesha fedha.",
    "Mai shiryawa yanzu zai iya dawo da kuɗin.",
    "Olùṣètò lè gba owó náà padà báyìí.",
  ],
  "The funds were returned to the sender.": [
    "Les fonds ont été renvoyés à l’expéditeur.",
    "Fedha zimerudishwa kwa mtumaji.",
    "An mayar da kuɗin ga wanda ya aiko.",
    "A ti dá owó náà padà fún ẹni tó fi ránṣẹ́.",
  ],
  "The sender still needs to fund this payment.": [
    "L’expéditeur doit encore financer ce paiement.",
    "Mtumaji bado anahitaji kulipia malipo haya.",
    "Har yanzu wanda ya aiko bai saka kuɗin ba.",
    "Ẹni tó fi ránṣẹ́ kò tíì fi owó sínú ìsanwó yìí.",
  ],
  "Code on this page": ["Code sur cette page", "Msimbo kwenye ukurasa huu", "Lambar sirri a wannan shafi", "Kóòdù lójú ìwé yìí"],
  "Sealed notes": ["Notes scellées", "Ujumbe uliofungwa", "Saƙonnin sirri", "Àwọn àkọsílẹ̀ àṣírí"],
  "Pay your own fees": ["Payez vos propres frais", "Lipa ada zako mwenyewe", "Biya kuɗin aikinka da kanka", "San owó iṣẹ́ tìrẹ fúnra rẹ"],
  "Swap 0.01 fUSD for fees": ["Échanger 0,01 fUSD contre des frais", "Badilisha 0.01 fUSD kwa ada", "Musanya 0.01 fUSD don kuɗin aiki", "Pààrọ̀ 0.01 fUSD fún owó iṣẹ́"],
  "Recovery code": ["Code de récupération", "Msimbo wa kurejesha", "Lambar dawowa", "Kóòdù ìmúpadàbọ̀sípò"],
  "Make my recovery code": ["Créer mon code de récupération", "Tengeneza msimbo wangu wa kurejesha", "Ƙirƙiri lambar dawowa ta", "Ṣẹ̀dá kóòdù ìmúpadàbọ̀sípò mi"],
  "Enter my recovery code": ["Saisir mon code de récupération", "Weka msimbo wangu wa kurejesha", "Shigar da lambar dawowa ta", "Tẹ kóòdù ìmúpadàbọ̀sípò mi"],
  "Phone-to-wallet payments": ["Paiements du téléphone au portefeuille", "Malipo kutoka simu hadi pochi", "Biya daga waya zuwa walat", "Ìsanwó láti fóònù sí àpò owó"],
  Privacy: ["Confidentialité", "Faragha", "Sirri", "Àṣírí"],
  Terms: ["Conditions", "Masharti", "Sharuɗɗa", "Àwọn òfin"],
  "Skip to content": ["Aller au contenu", "Ruka hadi maudhui", "Tsallaka zuwa abun ciki", "Fò sí àkóónú"],
  "Install app": ["Installer l’app", "Sakinisha programu", "Saka manhaja", "Fi áàpù sórí ẹ̀rọ"],
};
// Text with a number or a masked phone number inside.
const PATTERNS = [
  [/^Resend in (\d+)s$/, ["Renvoyer dans $1 s", "Tuma tena baada ya sekunde $1", "Sake tura bayan daƙiƙa $1", "Tún fi ránṣẹ́ ní ìṣẹ́jú-àáyá $1"]],
  [/^Number verified · (.+)$/, ["Numéro vérifié · $1", "Namba imethibitishwa · $1", "An tabbatar da lamba · $1", "A ti jẹ́rìísí nọ́ńbà · $1"]],
  [/^Collect (.+) test (fUSD|fBTC|fETH|QOR) now$/, ["Encaisser $1 test $2 maintenant", "Pokea $1 test $2 sasa", "Karɓi $1 test $2 yanzu", "Gba $1 test $2 nísinsìnyí"]],
  [/^Collect (.+) test (fBTC|fETH|QOR)$/, ["Encaisser $1 test $2", "Pokea $1 test $2", "Karɓi $1 test $2", "Gba $1 test $2"]],
  [/^Collect (.+) test fUSD$/, ["Encaisser $1 test fUSD", "Pokea $1 test fUSD", "Karɓi $1 test fUSD", "Gba $1 test fUSD"]],
  [/^Encrypting your wallet… (\d+)%$/, ["Chiffrement du portefeuille… $1 %", "Inasimba pochi yako… $1%", "Ana ɓoye walat ɗinka… $1%", "À ń pa àpò owó rẹ láṣìírí… $1%"]],
  [/^Unlocking your wallet… (\d+)%$/, ["Déverrouillage du portefeuille… $1 %", "Inafungua pochi yako… $1%", "Ana buɗe walat ɗinka… $1%", "À ń ṣí àpò owó rẹ… $1%"]],
  [/^(\d+) seconds$/, ["$1 secondes", "sekunde $1", "daƙiƙa $1", "ìṣẹ́jú-àáyá $1"]],
  [/^Available · (.+)$/, ["Disponible · $1", "Inapatikana · $1", "Akwai · $1", "Ó wà · $1"]],
];

export function pickLanguage() {
  try {
    const saved = localStorage.getItem("clainova.lang");
    if (LANGS[saved]) return saved;
  } catch {}
  for (const tag of navigator.languages || [navigator.language || ""]) {
    const code = String(tag).slice(0, 2).toLowerCase();
    if (LANGS[code]) return code;
  }
  return "en";
}

export function translate(text, lang) {
  const i = ORDER.indexOf(lang);
  if (i < 0) return text;
  if (WORDS[text]) return WORDS[text][i];
  for (const [pattern, out] of PATTERNS) if (pattern.test(text)) return text.replace(pattern, out[i]);
  return text;
}

function textNode(node, lang) {
  const raw = node.nodeValue;
  const trimmed = raw.trim();
  if (!trimmed || node.parentElement?.closest(".code, script, style, .no-translate")) return;
  const out = translate(trimmed, lang);
  if (out !== trimmed) node.nodeValue = raw.replace(trimmed, out);
}
function walk(root, lang) {
  if (root.nodeType === 3) return textNode(root, lang);
  if (root.nodeType !== 1) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) textNode(walker.currentNode, lang);
}

// Translates the page now and everything drawn on it later.
export function translatePage(lang) {
  if (!ORDER.includes(lang)) return;
  document.documentElement.lang = lang;
  walk(document.body, lang);
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === "characterData") textNode(c.target, lang);
      else c.addedNodes.forEach((n) => walk(n, lang));
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}

// A small menu in the header, so the recipient can switch at any time.
export function languageMenu(lang) {
  const select = document.createElement("select");
  select.className = "lang no-translate";
  select.setAttribute("aria-label", "Language");
  for (const [code, name] of Object.entries(LANGS)) select.append(new Option(name, code, false, code === lang));
  select.onchange = () => {
    try {
      localStorage.setItem("clainova.lang", select.value);
    } catch {}
    location.reload();
  };
  return select;
}
