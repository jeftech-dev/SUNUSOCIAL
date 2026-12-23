// All user-facing French copy, in one place so marketing can review it.
// Copy is ported from prototype/*.dc.html. Label maps are typed `Record<Enum, string>`, so a new
// enum value without its French label fails to compile.

import { fitsInSms, fitSms } from "./sms/text";
import type {
  BloodAlertLevel,
  BloodType,
  Category,
  CauseStatus,
  DonationStatus,
  Method,
  PayoutAttemptOutcome,
  PayoutKind,
  PayoutRetryBlocker,
  PayoutStatus,
  PayoutVerdict,
  ProofItemKind,
  StructureStatus,
  Urgency,
} from "./types";

export const fr = {
  app: {
    name: "SUNUSOCIAL",
    tagline: "Plateforme digitale de solidarité — Sénégal",
    title: "SUNUSOCIAL — Donnez avec confiance",
    description:
      "SUNUSOCIAL relie les donateurs aux orphelinats, pouponnières, foyers et centres vérifiés du Sénégal. Chaque don est suivi, et chaque structure publie une preuve de réception.",
  },

  landing: {
    headline: "Donnez avec confiance. Aidez avec impact.",
    intro:
      "SUNUSOCIAL relie les donateurs aux orphelinats, pouponnières, foyers et centres vérifiés du Sénégal. Chaque don est suivi, et chaque structure publie une preuve de réception.",
    ctaDonor: "Je suis Donateur",
    ctaStructure: "Je suis une Structure",
    trust: {
      verified: "Structures vérifiées",
      methods: "Orange Money · Wave",
      proof: "Preuve publiée pour chaque cause",
    },
    howItWorks: "Comment ça marche",
    explore: "Découvrir",
    seeCauses: "Voir les causes",
    seeBlood: "Le don de sang, comment ça marche",
    proofs: "Preuves de réception",
  },

  /** Temporary Sprint 1 page: checks fonts, colours and the region → commune lists. */
  foundations: {
    badge: "Version de développement",
    locationTitle: "Où se trouve votre structure\u00a0?",
    locationHint: "Choisissez la région, puis la commune.",
    region: "Région",
    commune: "Commune",
    selected: (commune: string, region: string) => `Commune choisie\u00a0: ${commune}, ${region}`,
  },

  nav: {
    main: "Navigation principale",
    causes: "Causes",
    profile: "Mon profil",
    blood: "Don de sang",
    mySpace: "Mon espace",
    hospitalDashboard: "Tableau de bord",
    hospitalAlert: "Émettre une alerte",
    login: "Se connecter",
    signup: "Créer un compte",
    logout: "Se déconnecter",
    forgotPassword: "Mot de passe oublié\u00a0?",
  },

  common: {
    loading: "Chargement…",
    seeMore: "Voir plus",
    donate: "Faire un don",
    verified: "Vérifié",
    verifiedStructure: "Structure vérifiée",
    urgent: "Urgent",
    almostThere: "Presque atteint",
    recent: "Récent",
    featured: "Coup de cœur de la semaine",
    cancel: "Annuler",
    confirm: "Confirmer",
    /** Payout recipient name when the donor's account has none. */
    donorFallbackName: "Donateur",
    back: "Retour",
  },

  categories: {
    Santé: "Santé",
    Alimentation: "Alimentation",
    Matériel: "Matériel",
  } satisfies Record<Category, string>,

  urgency: {
    normal: "Normale",
    urgent: "Urgent",
  } satisfies Record<Urgency, string>,

  methods: {
    orange_money: "Orange Money",
    wave: "Wave",
  } satisfies Record<Method, string>,

  /** Cause status as the structure sees it (timeline: Soumise → En modération → Approuvée → Active → Clôturée). */
  causeStatus: {
    pending_review: "En modération",
    active: "Active",
    refused: "Refusée",
    withdrawn: "Retirée",
    closed: "Clôturée",
    deleted: "Supprimée",
  } satisfies Record<CauseStatus, string>,

  causeTimeline: ["Soumise", "En modération", "Approuvée", "Active", "Clôturée"],

  donationStatus: {
    pending: "Paiement en cours",
    held: "Bloqué jusqu'à la fin de la cause",
    released: "Versé à la structure",
    refunded: "Remboursé",
    failed: "Paiement échoué",
  } satisfies Record<DonationStatus, string>,

  structureStatus: {
    pending: "En attente de validation",
    approved: "Validée",
    refused: "Refusée",
  } satisfies Record<StructureStatus, string>,

  bloodTypes: {
    "A+": "A+",
    "A-": "A−",
    "B+": "B+",
    "B-": "B−",
    "AB+": "AB+",
    "AB-": "AB−",
    "O+": "O+",
    "O-": "O−",
    unknown: "Je ne sais pas",
  } satisfies Record<BloodType, string>,

  bloodAlertLevels: {
    vitale: "Urgence vitale",
    urgente: "Urgent",
    normale: "Préventif",
  } satisfies Record<BloodAlertLevel, string>,

  blood: {
    allGroups: "tous groupes",
    allGroupsToggle: "Tous groupes",
    unitsLabel: (collected: number, needed: number) =>
      `${collected} / ${needed} poche${needed > 1 ? "s" : ""}`,
    donor: {
      title: "Don de sang",
      intro:
        "Les hôpitaux proches de chez vous publient une alerte quand un groupe sanguin vient à manquer. Vous êtes prévenu uniquement si votre groupe est recherché.",
      profileTitle: "Mon profil donneur",
      profileGroup: (group: string) => `Groupe ${group}`,
      profileNotSet: "Alertes désactivées",
      edit: "Modifier",
      save: "Enregistrer",
      cancel: "Annuler",
      saved: "Profil enregistré.",
      optInCta: "Activer les alertes don de sang",
      privacy:
        "Votre groupe sanguin est une donnée de santé. Un hôpital ne le voit que si vous confirmez votre venue, avec votre prénom, votre commune et votre créneau, jamais votre adresse.",
      alertsTitle: "Alertes des hôpitaux",
      filterMine: (group: string) => `Pour mon groupe (${group})`,
      filterMineNoGroup: "Pour mon groupe",
      filterAll: "Toutes",
      emptyMine: "Aucune alerte pour votre groupe en ce moment. Nous vous préviendrons.",
      emptyAll: "Aucune alerte en cours.",
      loading: "Chargement des alertes…",
      sentTo: (hospitalCommune: string, communes: string) =>
        `${hospitalCommune} · alerte envoyée à ${communes}`,
      deadline: (date: string) => `Jusqu'au ${date}`,
      enRoute: (n: number) => (n === 1 ? "1 donneur en route" : `${n} donneurs en route`),
      respond: "Je peux donner",
      confirmed: (slot: string) => `Venue confirmée · ${slot}`,
      cancelVisit: "Annuler ma venue",
      cancelling: "Annulation…",
      notRequested: "Groupe non recherché pour cette alerte",
      exampleTitle: "Exemple d'alerte reçue",
      exampleSms:
        "SUNUSOCIAL\u00a0: l'Hôpital Principal de Dakar recherche du sang O+ (Urgence vitale) à Médina. Confirmez votre venue sur sunusocial.sn/sang",
      exampleNote:
        "Envoyé uniquement aux donneurs du groupe recherché, dans les communes de votre région choisies par l'hôpital. Votre adresse n'est jamais partagée.",
      beforeTitle: "Avant de venir",
      before: [
        "Avoir entre 18 et 65 ans et peser plus de 50 kg",
        "Avoir mangé et bu dans les heures qui précèdent",
        "Apporter une pièce d'identité",
        "Le médecin de l'hôpital confirme votre aptitude sur place",
      ],
      badge: (n: number) => `${n} alerte${n > 1 ? "s" : ""} à traiter`,
    },
    /** Visit-slot labels: "aujourd'hui entre 14 h et 16 h", "le 12/11 entre 8 h et 10 h". */
    slotTime: {
      hours: (start: number, end: number) => `entre ${start} h et ${end} h`,
      today: (hours: string) => `aujourd'hui ${hours}`,
      tomorrow: (hours: string) => `demain ${hours}`,
      onDate: (day: number, month: number, hours: string) => `le ${day}/${month} ${hours}`,
    },
    slot: {
      title: "Confirmer ma venue",
      question: "Quand pouvez-vous venir\u00a0?",
      none: "Plus de créneau disponible pour cette alerte.",
      confirm: "Je confirme ma venue",
      confirming: "Confirmation…",
      privacy:
        "L'hôpital voit votre prénom, votre groupe sanguin, votre commune et votre créneau, pas votre adresse.",
      doneTitle: "Merci, l'hôpital est prévenu.",
      doneBody: (slot: string, hospital: string) =>
        `Rendez-vous ${slot} à ${hospital}. Un SMS de rappel vous sera envoyé 2 heures avant.`,
      back: "Retour aux alertes",
      close: "Fermer",
    },
    hospital: {
      stockTitle: "Niveau des réserves",
      stockUpdated: (date: string) => `Mis à jour le ${date}`,
      stockNever: "Pas encore renseigné",
      editStock: "Mettre à jour les stocks",
      cancel: "Annuler",
      save: "Enregistrer",
      saved: "Stocks enregistrés.",
      critical: "Critique",
      low: "Bas",
      ok: "Correct",
      units: (n: number) => `${n} poche${n > 1 ? "s" : ""}`,
      decrease: (group: string) => `Retirer une poche ${group}`,
      increase: (group: string) => `Ajouter une poche ${group}`,
      stockFootnote:
        "Les stocks augmentent automatiquement quand vous confirmez qu'un donneur a bien donné. Mettez-les à jour vous-même après une transfusion ou une collecte hors SUNUSOCIAL.",
      alertsTitle: "Alertes en cours",
      newAlert: "Émettre une alerte",
      none: "Aucune alerte pour le moment.",
      loading: "Chargement…",
      targeting: (communes: string) => `Ciblage\u00a0: ${communes}`,
      reached: (reached: number, responses: number) =>
        `${reached} prévenu${reached > 1 ? "s" : ""} · ${responses} réponse${responses > 1 ? "s" : ""}`,
      goalReached: "✓ Objectif atteint",
      closedBadge: "✓ Clôturée",
      closedByModerator: (reason: string) => `Clôturée par la modération\u00a0: ${reason}`,
      showDonors: (n: number) => (n > 1 ? `Voir les ${n} donneurs` : "Voir le donneur"),
      hideDonors: "Masquer les donneurs",
      waiting: "En attente de réponses…",
      closeAlert: "Clôturer l'alerte",
      confirmCloseTitle: "Clôturer cette alerte\u00a0?",
      confirmClose:
        "Les donneurs qui n'ont pas encore donné seront prévenus qu'ils n'ont plus besoin de venir.",
      donorCancelled: "Venue annulée",
      confirmDonation: "Confirmer le don",
      donationConfirmed: (group: string) => `✓ Don confirmé · +1 ${group}`,
      groupOnSite: "Groupe constaté sur place",
      groupOnSiteChoose: "Choisir le groupe…",
      donationDone: (name: string, group: string, before: number, after: number) =>
        `Don de ${name} confirmé · stock ${group}\u00a0: ${before} → ${after}`,
      thanksTitle: (n: number) => (n > 1 ? `Remercier les ${n} donneurs` : "Remercier le donneur"),
      thanksDefault: (hospital: string, collected: number, groups: string) =>
        collected > 1
          ? `Merci pour votre don de sang à ${hospital} ! Grâce à vous, ${collected} poches ${groups} ont été collectées. — SUNUSOCIAL`
          : `Merci pour votre don de sang à ${hospital} ! Grâce à vous, ${collected} poche ${groups} a été collectée. — SUNUSOCIAL`,
      thanksNote:
        "Envoyé par SMS et notification, uniquement aux donneurs dont le don est confirmé.",
      thanksSend: "Envoyer le message",
      thanksSent: (n: number) =>
        `Message de remerciement envoyé à ${n} donneur${n > 1 ? "s" : ""}.`,
      thanksAlready: "Message de remerciement envoyé.",
      pendingTitle: "Votre hôpital n'est pas encore validé",
    },
    composer: {
      title: "Alertes don de sang",
      intro:
        "Signalez un groupe sanguin en pénurie\u00a0: seuls les donneurs compatibles inscrits dans les communes choisies de votre région sont prévenus.",
      groups: "Groupes recherchés",
      level: "Niveau d'urgence",
      units: "Poches nécessaires",
      communes: (region: string) => `Communes ciblées · région de ${region}`,
      communesHint:
        "Seules les communes de votre région sont proposées. Les donneurs sont rattachés à la commune choisie à l'inscription, sans géolocalisation.",
      channels: "Canal d'envoi",
      channelSms: "SMS (recommandé)",
      channelApp: "Notification sur l'application",
      reach: (n: number) => `donneur${n > 1 ? "s" : ""} compatible${n > 1 ? "s" : ""}`,
      reachSuffix: (communes: string, n: number) =>
        n > 1
          ? `inscrits à ${communes} recevront l'alerte.`
          : `inscrit à ${communes} recevra l'alerte.`,
      reachNoCommune: "Choisissez au moins une commune.",
      send: "Envoyer l'alerte",
      sending: "Envoi…",
      sentTitle: "Alerte envoyée",
      sentBody: (n: number) =>
        `${n} donneur${n > 1 ? "s" : ""} compatible${n > 1 ? "s" : ""} ${n > 1 ? "seront prévenus" : "sera prévenu"}. Les réponses apparaissent sur votre tableau de bord.`,
      another: "Émettre une autre alerte",
      dashboard: "Retour au tableau de bord",
    },
    moderation: {
      title: "Alertes don de sang",
      back: "← Retour aux files",
      tabOpen: "En cours",
      tabClosed: "Clôturées",
      empty: "Aucune alerte.",
      loading: "Chargement…",
      responders: (n: number) => `${n} réponse${n > 1 ? "s" : ""}`,
      close: "Clôturer l'alerte",
      reasonLabel: "Motif de la clôture (envoyé à l'hôpital)",
      confirmClose: "Confirmer la clôture",
      cancel: "Annuler",
      moderatorClosed: (n: number) =>
        `${n} alerte${n > 1 ? "s" : ""} clôturée${n > 1 ? "s" : ""} par la modération pour cet hôpital`,
      closedReason: (reason: string) => `Motif\u00a0: ${reason}`,
      done: "Alerte clôturée.",
      link: "Alertes don de sang",
    },
  },

  /**
   * Public page /don-de-sang (DB-19). It describes the module as built and never names a hospital
   * or an alert. Wording to be validated by the board, with "Avant de venir" (blood.donor.before).
   */
  bloodInfo: {
    title: "Don de sang",
    steps: [
      {
        title: "Créez votre compte",
        body: "Inscrivez-vous avec votre numéro de téléphone, puis activez les alertes en indiquant votre groupe sanguin («\u00a0Je ne sais pas\u00a0» est possible), votre région et votre commune.",
      },
      {
        title: "Un hôpital a besoin de sang",
        body: "Un hôpital vérifié publie une alerte. Vous êtes prévenu si votre groupe est recherché dans votre commune.",
      },
      {
        title: "Vous confirmez votre venue",
        body: "Vous choisissez un créneau. Vous pouvez annuler si vous avez un empêchement.",
      },
      {
        title: "Vous donnez à l'hôpital",
        body: "Le médecin confirme votre aptitude sur place, puis l'hôpital enregistre votre don.",
      },
    ],
    ctaTitle: "Prêt à aider\u00a0?",
    ctaBody:
      "L'inscription est gratuite. Vous pouvez désactiver les alertes à tout moment depuis votre espace.",
    cta: "Devenir donneur",
    ctaDonor: "Voir mon espace don de sang",
    privacyTitle: "Vos données de santé",
    privacy:
      "Votre groupe sanguin est une donnée de santé. Un hôpital ne le voit que si vous confirmez votre venue, avec votre prénom, votre commune et votre créneau, jamais votre adresse. Les alertes en cours ne sont visibles que par les donneurs connectés.",
  },

  bloodAlertLevelHints: {
    vitale: "Moins de 24 h",
    urgente: "Sous 72 h",
    normale: "Sous 2 semaines",
  } satisfies Record<BloodAlertLevel, string>,

  auth: {
    back: "← Retour à l'accueil",
    joinTitle: "Rejoignez la chaîne de solidarité.",
    joinIntro:
      "Donateurs\u00a0: un numéro de téléphone suffit. Structures et hôpitaux\u00a0: un e-mail professionnel et votre récépissé ou agrément.",
    tabDonor: "Donateur",
    tabOrganization: "Structure ou hôpital",
    login: {
      donorTitle: "Bon retour parmi nous",
      donorIntro: "Connectez-vous avec votre numéro et votre mot de passe.",
      orgTitle: "Connexion structure ou hôpital",
      orgIntro:
        "Connectez-vous avec votre e-mail professionnel et votre mot de passe. Un code de vérification sera envoyé au téléphone du responsable.",
      submit: "Se connecter",
      noAccount: "Pas encore de compte\u00a0?",
      createAccount: "Créer un compte",
      privacy: "Vos données sont chiffrées et ne sont jamais revendues.",
    },
    signup: {
      donorTitle: "Créer un compte donateur",
      donorIntro: "Trente secondes, sans carte bancaire. Votre numéro sera confirmé par SMS.",
      orgTitle: "Inscrire ma structure",
      orgIntro: "Votre dossier sera vérifié par notre équipe avant la publication de vos causes.",
      hasAccount: "Déjà inscrit\u00a0?",
      terms: "En continuant, vous acceptez les conditions d’utilisation de SUNUSOCIAL.",
      sendCode: "Recevoir le code par SMS",
      submitOrg: "Envoyer mon dossier",
      orgPasswordHint: "12 caractères minimum · double authentification par SMS à chaque connexion",
      donorPasswordHint: "8 caractères minimum",
      hospitalNote:
        "Les hôpitaux ne créent pas de cagnotte\u00a0: ils publient des alertes quand un groupe sanguin manque, envoyées aux donneurs compatibles autour d'eux.",
      sent: {
        title: "Dossier envoyé",
        body: "Vérification par notre équipe en cours. Vous recevrez un SMS dès que votre structure sera validée.",
        login: "Aller à la connexion",
      },
    },
    fields: {
      fullName: "Prénom et nom",
      phone: "Numéro de téléphone",
      phonePlaceholder: "77 123 45 67",
      password: "Mot de passe",
      newPassword: "Nouveau mot de passe",
      email: "E-mail professionnel",
      organizationName: "Nom de la structure",
      structureType: "Type de structure",
      responsiblePhone: "Téléphone du responsable",
      responsiblePhoneHint:
        "Il sera confirmé par un code SMS, puis recevra un code à chaque connexion.",
      receipt: "Récépissé ministériel ou agrément (PDF ou image)",
      receiptHint: "PDF, JPG ou PNG · 5 Mo max.",
      payoutTitle: "Compte de réception des fonds",
      payoutNumber: "Numéro du compte",
      holderName: "Nom du responsable",
      payoutHint:
        "Les fonds de vos causes seront versés sur ce numéro. Il sera confirmé par un code SMS, puis vérifié par notre équipe.",
      code: "Code reçu par SMS",
    },
    blood: {
      title: "Profil don de sang (facultatif)",
      optIn: "Je veux recevoir les alertes de don de sang",
      hint: "Pour recevoir les alertes des hôpitaux proches quand votre groupe sanguin est recherché.",
      bloodType: "Groupe sanguin",
      sms: "Recevoir aussi les alertes par SMS",
    },
    otp: {
      sentTo: (to: string) => `Un code à 6 chiffres a été envoyé par SMS au ${to}.`,
      sentToBoth: (contact: string, payout: string) =>
        `Deux codes à 6 chiffres ont été envoyés par SMS\u00a0: au ${contact} (téléphone du responsable) et au ${payout} (compte de réception des fonds).`,
      sentShort: (to: string) => `Code envoyé au ${to}.`,
      notSentLogin:
        "Votre demande de code n'a pas abouti. Si vous avez déjà reçu un code pour cette connexion, essayez-le\u00a0: un code expire au plus tard 10 minutes après son envoi.",
      notResent:
        "Votre demande de code n'a pas abouti. Si vous en avez déjà reçu un, essayez le dernier\u00a0: un code expire au plus tard 10 minutes après son envoi.",
      notResentBoth:
        "Tous les codes n'ont pas pu être renvoyés. Essayez le dernier code reçu sur chaque numéro\u00a0: un code expire au plus tard 10 minutes après son envoi.",
      contactCode: "Code reçu sur le téléphone du responsable",
      payoutCode: "Code reçu sur le numéro du compte",
      verify: "Vérifier le code et continuer",
      validate: "Valider",
      resend: "Renvoyer le code",
      resendIn: (seconds: number) => `Renvoyer le code dans ${seconds}\u00a0s`,
      mfaTitle: "Vérification en deux étapes",
      mfaIntro: "Pour protéger votre espace, saisissez le code reçu sur le téléphone du compte.",
    },
    reset: {
      title: "Mot de passe oublié",
      donorIntro: "Saisissez votre numéro\u00a0: nous vous envoyons un code par SMS.",
      orgIntro: "Saisissez votre e-mail\u00a0: nous vous envoyons un lien valable 30 minutes.",
      submitDonor: "Changer mon mot de passe",
      sendLink: "Recevoir le lien",
      linkSent:
        "Si un compte correspond à cette adresse, un lien vient d'être envoyé. Il est valable 30 minutes et utilisable une seule fois.",
      newTitle: "Choisir un nouveau mot de passe",
      done: "Mot de passe changé. Toutes vos sessions ont été fermées.",
      doneOrg: "Mot de passe changé. Le code SMS vous sera demandé à la prochaine connexion.",
    },
    logout: "Déconnexion",
  },

  moderation: {
    title: "SUNUSOCIAL — Modération",
    badge: "PLATEFORME DE MODÉRATION",
    loginTitle: "Connexion",
    loginIntro: "Accès réservé à l'équipe SUNUSOCIAL.",
    email: "Adresse e-mail",
    footer: "Connexion journalisée · double authentification activée",
    queuesTitle: "Files de modération",
    queuesSoon: "Les files (inscriptions, causes, preuves…) arrivent au sprint 5.",
    featuredLink: "Choisir le Coup de cœur de la semaine →",
    tabs: {
      structures: "Inscriptions",
      causes: "Causes",
      proofs: "Preuves",
      deletions: "Suppressions",
      refunds: "Remboursements",
      extensions: "Prolongations",
      payoutChanges: "Comptes de réception",
    },
    tabCount: (label: string, count: number) => `${label} (${count})`,
    loading: "Chargement des files…",
    emptyStructures: "Aucune inscription à valider.",
    emptyCauses: "Aucune cause à valider.",
    emptyProofs: "Aucune preuve à valider.",
    emptyDeletions: "Aucune demande de suppression.",
    emptyRefunds: "Aucune demande de remboursement.",
    emptyExtensions: "Aucune demande de prolongation.",
    emptyPayoutChanges: "Aucun changement de compte à valider.",
    extensionKindCause: "Date limite de la cause",
    extensionKindProof: "Délai de preuve",
    extensionDates: (current: string, requested: string) => `${current} → ${requested}`,
    extensionNoCurrent: "Aucune échéance",
    payoutChangeMeta: (method: string, holder: string) => `${method} · ${holder}`,
    confirmExtensionApprove: "Accorder",
    confirmExtensionRefuse: "Refuser",
    confirmPayoutApprove: "Valider le compte",
    confirmPayoutRefuse: "Refuser le compte",
    deletionRaised: (amount: string) => `${amount} collectés`,
    refundMeta: (donor: string, amount: string) => `${donor} · ${amount}`,
    reasonFromStructure: (reason: string) => `Motif\u00a0: ${reason}`,
    decisionReasonLabel: "Motif de la décision (visible par la structure et les donateurs)",
    structureMeta: (type: string, region: string) => `${type} · ${region}`,
    hasPayout: "Compte de réception fourni",
    structureContact: (name: string, phone: string, email: string) =>
      `Responsable\u00a0: ${name} · ${phone} · ${email}`,
    structurePlace: (commune: string, region: string) => `${commune}, ${region}`,
    receiptNo: (no: string) => `Récépissé n°\u00a0${no}`,
    viewReceipt: "Voir le récépissé ou l'agrément",
    receiptMissing: "Document introuvable",
    payoutAccount: (method: string, number: string, holder: string) =>
      `Compte de réception\u00a0: ${method} ${number} · ${holder}`,
    noPayoutAccount: "Pas de compte de réception (hôpital)",
    causeGoal: (goal: string) => `Objectif\u00a0: ${goal}`,
    causeDeadline: (date: string) => `Date limite\u00a0: ${date}`,
    approve: "Approuver",
    refuse: "Refuser",
    validate: "Valider la preuve",
    escalate: "Demander des compléments",
    reviewProof: "Voir le dossier",
    hideProof: "Masquer le dossier",
    flaggedBadge: "Éléments signalés",
    refuseReasonLabel: "Motif du refus (visible par la structure)",
    refuseReasonRequired: "Indiquez un motif de refus.",
    decisionReasonRequired: "Indiquez le motif de votre décision.",
    refuseReasonPlaceholder: "Ex.\u00a0: le devis des travaux est manquant.",
    confirmRefuse: "Confirmer le refus",
    confirmEscalate: "Confirmer la demande",
    escalateReasonLabel: "Ce qui manque (visible par la structure)",
    cancel: "Annuler",
    done: "Décision enregistrée.",
    suspended: {
      title: "Comptes suspendus",
      intro:
        "Structures suspendues pour une preuve de réception en retard. Leurs causes sont masquées jusqu'à la levée de la suspension.",
      since: (date: string) => `Compte suspendu depuis le ${date}`,
      lateProof: (cause: string, date: string) =>
        `«\u00a0${cause}\u00a0» · preuve attendue le ${date}`,
      proofStatus: {
        submitted: "dossier envoyé, à valider",
        escalated: "compléments demandés",
        validated: "dossier validé",
      },
      noProof: "aucun dossier envoyé",
      noLateProof: "Plus aucune preuve en retard.",
      remind: "Relancer la structure",
      lift: "Lever la suspension",
      reminded: "Rappel envoyé à la structure.",
      lifted: "Suspension levée.",
    },
    decided: {
      structureApproved: "Structure approuvée — elle a été notifiée.",
      structureRefused: "Structure refusée — elle a été notifiée.",
      causeApproved: "Cause approuvée — la structure a été notifiée.",
      causeRefused: "Cause refusée — la structure a été notifiée.",
      proofValidated: "Preuve validée et publiée.",
      proofEscalated: "Compléments demandés — la structure a été notifiée.",
      deletionApproved: "Suppression approuvée — la structure et les donateurs ont été notifiés.",
      deletionMaintained: "Cause maintenue — la structure a été notifiée.",
      refundApproved: "Remboursement approuvé — le donateur a été notifié.",
      refundRejected: "Remboursement refusé — le donateur a été notifié.",
      extensionApproved: "Prolongation accordée — la structure a été notifiée.",
      extensionRefused: "Prolongation refusée — la structure a été notifiée.",
      payoutApproved: "Compte de réception validé — la structure a été notifiée.",
      payoutRefused: "Compte de réception refusé — la structure a été notifiée.",
    },
    fundOutcomeLabel: "Sort des fonds",
    fundOutcomeRefund: "Rembourser les donateurs",
    fundOutcomePayout: "Verser à la structure",
    confirmDeletionApprove: "Approuver la suppression",
    confirmDeletionMaintain: "Maintenir la cause",
    confirmRefundApprove: "Approuver le remboursement",
    confirmRefundReject: "Refuser le remboursement",
  },

  /** Moderation: payouts that did not complete (/versements, DT-4). */
  payoutReview: {
    title: "Versements à vérifier",
    link: (count: number) => (count > 0 ? `Versements à vérifier (${count})` : "Versements"),
    intro:
      "«\u00a0Vérifier\u00a0» interroge NabooPay sans envoyer d'argent. «\u00a0Relancer\u00a0» n'est possible que si NabooPay confirme que rien n'a été payé.",
    empty: "Aucun versement à vérifier.",
    queueTitle: "En file d'attente",
    duplicatesTitle: "Signalés comme possibles doubles paiements",
    duplicatesIntro:
      "Ces versements sont payés, mais un autre envoi a peut-être payé aussi. Contactez le support NabooPay avec les références de l'historique.",
    strayReference: (orderId: string) => `Paiement non expliqué chez NabooPay\u00a0: ${orderId}`,
    kinds: {
      release: "Versement à la structure",
      refund: "Remboursement d'un don",
    } satisfies Record<PayoutKind, string>,
    status: {
      queued: "En file d'attente",
      sending: "Envoi en cours",
      completed: "Payé",
      pending_review: "En vérification chez NabooPay",
      unknown: "Résultat inconnu",
      failed: "Échoué",
    } satisfies Record<PayoutStatus, string>,
    recipient: (name: string, method: string, phone: string) => `${name} · ${method} · ${phone}`,
    targetChanged: (target: string) =>
      `Le compte de réception de la structure a changé\u00a0: le prochain envoi ira à ${target}.`,
    truncated:
      "Seuls les versements les plus anciens sont affichés. Les suivants apparaîtront ensuite.",
    suspended:
      "Structure suspendue. La suspension ne bloque pas le versement des fonds de cette cause.",
    createdAt: (date: string) => `Créé le ${date}`,
    reference: (orderId: string) => `Référence NabooPay\u00a0: ${orderId}`,
    attemptsTitle: (count: number) => `Historique des envois (${count})`,
    attempt: (number: number, date: string, wallet: string, outcome: string) =>
      `Envoi ${number}, ${date}, ${wallet}\u00a0: ${outcome}`,
    wallet: (method: string, phone: string) => `${method} ${phone}`,
    outcomes: {
      sending: "envoi en cours",
      completed: "payé",
      pending: "en vérification chez NabooPay",
      failed: "échoué chez NabooPay",
      refused: "demande refusée par NabooPay",
      conflict: "NabooPay occupé, rien envoyé",
      unknown: "résultat inconnu",
      not_paid: "non payé, confirmé par le support NabooPay",
    } satisfies Record<PayoutAttemptOutcome, string>,
    lastCheck: (date: string, result: string) =>
      `Dernière vérification le ${date}\u00a0: ${result}`,
    verdictShort: {
      paid: "payé",
      pending: "en cours chez NabooPay",
      not_paid: "non payé",
      unproven: "impossible à confirmer",
      unreadable: "NabooPay n'a pas répondu",
    } satisfies Record<PayoutVerdict, string>,
    recheck: "Vérifier",
    rechecking: "Vérification…",
    retry: "Relancer",
    retrying: "Relance…",
    verdict: {
      paid: "NabooPay confirme que ce versement a été payé. Il est marqué comme payé.",
      pending: "NabooPay traite encore ce versement. Ne le relancez pas.",
      not_paid: "NabooPay confirme que rien n'a été payé.",
      unproven:
        "NabooPay ne permet pas de confirmer si ce versement a été payé. Pour éviter de payer deux fois, il ne peut pas être relancé. Contactez le support NabooPay.",
      unreadable: "NabooPay ne répond pas. Rien n'a été envoyé. Réessayez dans quelques minutes.",
    } satisfies Record<PayoutVerdict, string>,
    retried:
      "Versement relancé. NabooPay sera interrogé une dernière fois juste avant l'envoi de l'argent.",
    confirmTitle: "Relancer ce versement\u00a0?",
    confirmBody: (amount: string, recipient: string) =>
      `${amount} seront envoyés à ${recipient}. Un envoi d'argent ne peut pas être annulé.`,
    confirmLabel: "Relancer le versement",
    reasonLabel: "Motif de la relance (conservé dans l'historique)",
    reasonRequired: "Indiquez le motif de la relance.",
    targetOutdated:
      "Le compte de réception a changé depuis l'affichage. Vérifiez le nouveau compte, puis relancez.",
    notFound: "Ce versement n'existe pas.",
    notCheckable: "Ce versement est déjà payé, en file d'attente ou en cours d'envoi.",
    blockers: {
      not_failed: "Seul un versement échoué peut être relancé. Son état a peut-être changé.",
      not_proven:
        "Rien ne prouve que ce versement n'a pas été payé\u00a0: il ne peut pas être relancé. Contactez le support NabooPay.",
      not_confirmed:
        "La dernière vérification n'a pas pu confirmer que rien n'a été payé. Vérifiez de nouveau, puis contactez le support NabooPay si le résultat reste le même.",
      too_soon: "Relance possible 5 minutes après le dernier envoi.",
      account_change_pending:
        "Un changement du compte de réception attend votre décision. Traitez-le avant de relancer.",
      not_owed:
        "Les dons concernés ont changé depuis ce versement\u00a0: il ne peut pas être relancé. Contactez l'équipe technique.",
    } satisfies Record<PayoutRetryBlocker, string>,
  },

  /** 03 Accueil donateur. */
  feed: {
    hello: (firstName: string) => `Bonjour ${firstName} 👋`,
    /** Title for a visitor without an account. */
    visitorTitle: "Les causes à soutenir",
    intro: "Voici les besoins vérifiés qui attendent votre soutien aujourd'hui.",
    all: "Tous",
    categoriesLabel: "Catégories",
    refine: "Affiner\u00a0:",
    searchLabel: "Rechercher une cause",
    searchPlaceholder: "Rechercher une cause (ex.\u00a0: lait, fauteuils)",
    editorial: "Sélection éditoriale SUNUSOCIAL",
    seeCause: "Voir la cause →",
    loadMore: "Afficher plus de causes",
    empty: "Aucune cause ne correspond à ces filtres.",
    resetFilters: "Effacer les filtres",
    noCauses: "Aucune cause n'est ouverte pour le moment. Revenez bientôt\u00a0!",
    urgentTag: "URGENT",
    raisedOf: (raised: string, goal: string) => `${raised} collectés sur ${goal}`,
  },

  /** 04 Détail de la cause. */
  causeDetail: {
    back: "← Toutes les causes",
    category: (category: string) => `Catégorie\u00a0: ${category}`,
    urgency: (urgency: string) => `Urgence\u00a0: ${urgency}`,
    raised: "Collectés",
    goalOf: "sur un objectif de",
    reached: (percent: number) => `${percent}\u00a0% atteint`,
    donors: (count: number) => (count > 1 ? `${count} donateurs` : `${count} donateur`),
    endDate: (date: string) => `Se termine le ${date}`,
    endDateSub: (goal: string) =>
      `Objectif de ${goal} · les dons restent ouverts jusqu'à cette date.`,
    endGoal: (goal: string) => `Se termine à ${goal}`,
    endGoalSub: (date: string) => `ou le ${date} au plus tard, au premier des deux.`,
    daysLeft: (days: number) =>
      days <= 0 ? "Dernier jour" : days === 1 ? "Plus qu'un jour" : `Plus que ${days} jours`,
    closed: "Cette cause est clôturée. Merci à tous les donateurs\u00a0!",
    netAmounts:
      "L'objectif et le montant collecté correspondent à ce que la structure reçoit\u00a0: les frais sont déjà retirés de chaque don.",
    fundsRule: "RÈGLE VALIDÉE",
    fundsNote:
      "Les dons sont conservés par NabooPay puis versés à la structure à la fin de la cause\u00a0: à l'objectif ou à la date limite, au premier des deux.",
    paymentFailed:
      "Le paiement n'a pas abouti\u00a0: votre don n'a pas été compté. Vous pouvez réessayer.",
    similar: "Causes similaires",
    accountNeeded: "Il faut un compte donateur pour donner. Pas encore inscrit\u00a0?",
    donorsOnly: "Les dons se font avec un compte donateur.",
    notFound: "Cette cause n'existe plus.",
    notFoundBack: "Voir les causes ouvertes",
  },

  /** 05 Modal de don (PARCOURS S18). */
  donation: {
    dialogLabel: (title: string) => `Faire un don pour «\u00a0${title}\u00a0»`,
    support: (organization: string) => `Soutenir · ${organization}`,
    close: "Fermer",
    amountLabel: "Montant de votre don",
    sentLabel: "Montant envoyé",
    receivedLabel: "Montant reçu par la structure",
    amountPlaceholder: "Saisissez un montant",
    minimum: (min: string) => `Don minimum\u00a0: ${min}.`,
    methodLabel: "Moyen de paiement",
    yourGift: "Votre don",
    fee: (rate: string) => `Frais NabooPay (${rate})`,
    platformFee: (rate: string) => `Commission SUNUSOCIAL (${rate})`,
    structureReceives: "La structure recevra",
    holdNote: (fees: string, net: string) =>
      `Frais NabooPay et commission SUNUSOCIAL : ${fees} → la structure recevra ${net} · conservé jusqu'à la fin de la cause.`,
    confirm: (amount: string) => `Confirmer le don · ${amount}`,
    redirecting: "Redirection vers le paiement…",
    secure: "Paiement sécurisé par NabooPay",
  },

  /** 05b Retour de paiement (success_url de NabooPay). */
  donationResult: {
    title: "Votre don",
    pendingTitle: "Confirmation du paiement…",
    pendingBody:
      "Nous attendons la confirmation de NabooPay. Cette page se met à jour toute seule, vous pouvez aussi revenir plus tard\u00a0: votre don apparaîtra dans votre profil.",
    heldTitle: "Merci\u00a0! Votre don est confirmé.",
    heldBody: (amount: string, method: string, title: string) =>
      `${amount} via ${method} pour «\u00a0${title}\u00a0». Les fonds restent bloqués jusqu'à la fin de la cause, puis sont versés à la structure. Vous serez prévenu dès qu'elle publiera sa preuve de réception.`,
    newProgress: "Nouvelle progression",
    progressOf: (raised: string, goal: string) => `${raised} / ${goal}`,
    lateTitle: "Cette cause était déjà clôturée",
    lateBody: (net: string) =>
      `Votre paiement est arrivé après la clôture de la cause\u00a0: il ne lui est pas compté. ${net} vous seront remboursés automatiquement sur votre numéro (votre don moins les frais NabooPay).`,
    failedTitle: "Le paiement n'a pas abouti",
    failedBody: "Rien n'a été compté. Vous pouvez réessayer depuis la page de la cause.",
    notFound: "Ce don est introuvable.",
    again: "Faire un autre don",
    browse: "Parcourir d'autres causes",
    history: "Voir mes dons",
    backToCause: "Retour à la cause",
  },

  /** Simulateur de paiement (PAYMENT_PROVIDER=mock, développement et préproduction). */
  simulator: {
    badge: "Simulateur · aucun argent réel",
    title: "Paiement simulé",
    intro:
      "Cette page remplace la page de paiement NabooPay en développement. «\u00a0Payer\u00a0» confirme le paiement comme le ferait NabooPay\u00a0; «\u00a0Annuler\u00a0» simule un abandon.",
    summary: (amount: string, method: string) => `${amount} via ${method}`,
    pay: "Payer",
    cancel: "Annuler",
    notPending: "Ce don n'attend plus de paiement.",
    seeDonation: "Voir le don",
  },

  /** 06 Profil donateur (PARCOURS S19). */
  profile: {
    title: "Mon profil",
    total: "Total donné",
    causes: "Causes soutenues",
    impact: (count: number, total: string) =>
      `Vous avez contribué à ${count} cause${count > 1 ? "s" : ""} pour un total de ${total}.`,
    history: "Mes donations",
    empty: "Vous n'avez pas encore fait de don.",
    emptyCta: "Découvrir les causes",
    loadMore: "Afficher plus",
    dateMethod: (date: string, method: string) => `${date} · ${method}`,
    proofValidated: (count: number) => `Preuve de réception validée · ${count} éléments`,
    proofPending: "En attente de preuve",
    lateRefund: (net: string) =>
      `Cause déjà clôturée à l'arrivée du paiement\u00a0: ${net} vous seront remboursés automatiquement.`,
    requestRefund: "Demander un remboursement",
    refundReasonLabel: "Motif de votre demande",
    refundReasonPlaceholder: "Ex.\u00a0: je me suis trompé de cause.",
    refundPhoneLabel: "Numéro où recevoir le remboursement",
    refundPhoneHint: "Par défaut, votre numéro vérifié. Un autre numéro se confirme par SMS.",
    refundSendCode: "Recevoir un code",
    refundCodeLabel: "Code reçu par SMS sur ce numéro",
    refundSubmit: "Envoyer la demande",
    refundHint: (net: string) =>
      `Tant que les fonds sont bloqués, vous pouvez être remboursé de ${net} (votre don moins les frais NabooPay).`,
    causeDeletedRefunded: (net: string, reason: string) =>
      `Cause supprimée${reason ? ` (${reason})` : ""}. Votre don vous est remboursé\u00a0: ${net}.`,
    causeDeletedPaidOut: (reason: string) =>
      `Cause supprimée${reason ? ` (${reason})` : ""}. Les fonds ont été versés à la structure, qui doit en justifier l'emploi.`,
    refundStatusPending: "Remboursement demandé — en cours d'examen.",
    refundStatusInProgress: (net: string) =>
      `Remboursement accepté\u00a0: ${net} en cours de versement sur votre numéro.`,
    refundStatusRefunded: (net: string) => `Remboursé\u00a0: ${net} reversés sur votre numéro.`,
    refundStatusRejected: "Demande de remboursement refusée.",
  },

  notifications: {
    bloodAlertTitle: (groups: string) => `Alerte don de sang\u00a0: ${groups}`,
    bloodAlertBody: (hospital: string, level: string) =>
      `${hospital} recherche du sang (${level}). Choisissez un créneau pour confirmer votre venue.`,
    bloodResponseTitle: "Nouveau donneur attendu",
    bloodResponseBody: (name: string, group: string, slot: string) =>
      `${name} (${group}) viendra ${slot}.`,
    bloodCancelTitle: "Venue annulée",
    bloodCancelBody: (name: string, group: string, slot: string) =>
      `${name} (${group}) ne viendra plus ${slot}.`,
    bloodReminderTitle: "Rappel\u00a0: votre don de sang",
    bloodReminderBody: (hospital: string, slot: string) =>
      `Vous êtes attendu ${slot} à ${hospital}.`,
    bloodClosedTitle: "Alerte terminée",
    bloodClosedBody: (hospital: string) =>
      `L'alerte de ${hospital} est terminée. Vous n'avez plus besoin de venir.`,
    bloodThanksTitle: (hospital: string) => `Merci de la part de ${hospital}`,
    bloodModeratorClosedTitle: "Alerte clôturée par la modération",
    bloodModeratorClosedBody: (reason: string) =>
      `Votre alerte a été clôturée par un modérateur\u00a0: ${reason}`,
    donationConfirmedTitle: "Don confirmé",
    donationConfirmedBody: (amount: string, title: string) =>
      `Votre don de ${amount} pour «\u00a0${title}\u00a0» est confirmé. Les fonds restent bloqués jusqu'à la fin de la cause.`,
    lateRefundTitle: "Cause déjà clôturée\u00a0: don remboursé",
    lateRefundBody: (amount: string, net: string, title: string) =>
      `La cause «\u00a0${title}\u00a0» était déjà clôturée quand votre paiement de ${amount} est arrivé. Il ne lui est pas compté\u00a0: ${net} (votre don moins les frais NabooPay) vous seront remboursés automatiquement sur votre numéro. Découvrez des causes similaires sur SUNUSOCIAL.`,
    structureApprovedTitle: "Structure validée",
    structureApprovedBody:
      "Votre structure est validée. Vous pouvez maintenant publier des causes.",
    structureRefusedTitle: "Inscription refusée",
    structureRefusedBody: (reason: string) => `Votre inscription a été refusée\u00a0: ${reason}`,
    causeApprovedTitle: "Cause approuvée",
    causeApprovedBody: (title: string) => `Votre cause «\u00a0${title}\u00a0» est publiée.`,
    causeRefusedTitle: "Cause refusée",
    causeRefusedBody: (title: string, reason: string) =>
      `Votre cause «\u00a0${title}\u00a0» a été refusée\u00a0: ${reason}. Vous pouvez la modifier et la renvoyer.`,
    proofPublishedTitle: "Preuve de réception disponible",
    proofPublishedBody: (title: string) =>
      `La structure a publié la preuve de réception de la cause «\u00a0${title}\u00a0». Vous pouvez la consulter.`,
    proofValidatedTitle: "Preuve validée",
    proofValidatedBody: (title: string) =>
      `La preuve de réception de «\u00a0${title}\u00a0» a été validée. Merci\u00a0!`,
    proofEscalatedTitle: "Preuve à compléter",
    proofEscalatedBody: (title: string, reason: string) =>
      `Le dossier de «\u00a0${title}\u00a0» doit être complété\u00a0: ${reason}`,
    fundsReleasedTitle: "Fonds versés",
    fundsReleasedBody: (title: string, amount: string, days: number) =>
      `Les fonds de «\u00a0${title}\u00a0» (${amount}) ont été versés sur votre compte de réception. Vous avez ${days} jours pour publier la preuve de réception.`,
    proofReminderTitle: "Preuve de réception en retard",
    proofReminderBody: (title: string, date: string) =>
      `La preuve de «\u00a0${title}\u00a0» était attendue le ${date}. Publiez-la depuis votre espace pour que la modération puisse lever la suspension.`,
    suspensionLiftedTitle: "Suspension levée",
    suspensionLiftedBody:
      "Votre structure n'est plus suspendue\u00a0: vos causes sont de nouveau visibles et vous pouvez en publier.",
    suspendedTitle: "Structure suspendue",
    suspendedBody: (title: string) =>
      `Faute de preuve de réception dans le délai, votre structure est suspendue et vos causes sont masquées\u00a0: ${title}. Publiez la preuve puis contactez la modération pour lever la suspension.`,
    payoutAlertTitle: "Versement à vérifier",
    payoutAlertBody: (detail: string) => `Un versement nécessite une intervention\u00a0: ${detail}`,
    deletionApprovedTitle: "Cause supprimée",
    deletionApprovedBody: (title: string, reason: string) =>
      `La cause «\u00a0${title}\u00a0» a été supprimée\u00a0: ${reason}`,
    deletionMaintainedTitle: "Cause maintenue",
    deletionMaintainedBody: (title: string, reason: string) =>
      `Votre demande de suppression de «\u00a0${title}\u00a0» a été refusée\u00a0: ${reason}. La cause reste active.`,
    deletionDonorRefundBody: (title: string, net: string) =>
      `La cause «\u00a0${title}\u00a0» a été supprimée. Votre don vous est remboursé\u00a0: ${net} (votre don moins les frais NabooPay) sur votre numéro.`,
    deletionDonorRefundManualBody: (title: string, net: string) =>
      `La cause «\u00a0${title}\u00a0» a été supprimée. Votre don de ${net} vous sera remboursé\u00a0: la modération vous contactera pour convenir du numéro.`,
    /** Details of the "Versement à vérifier" alert sent to moderators (payout worker). */
    payoutBlockedDetail: (payoutId: string, attempts: number) =>
      `versement ${payoutId} bloqué après ${attempts} tentatives (409)`,
    /** Detail of the alert sent to moderators when a paid order cannot be recorded (webhook). */
    paymentUnrecordedDetail: (orderId: string, expected: string, received: string) =>
      `paiement ${orderId} reçu mais non enregistré (attendu : ${expected}, reçu : ${received})`,
    payoutFailedDetail: (payoutId: string, reason: string) =>
      `versement ${payoutId} échoué\u00a0: ${reason}`,
    payoutFailedReasons: {
      refused: "demande refusée par NabooPay",
      provider: "NabooPay le signale comme échoué",
      unproven: "impossible de confirmer qu'un envoi précédent n'a pas été payé",
      not_owed: "les dons concernés ont changé",
    },
    payoutUnreadableDetail: (payoutId: string) =>
      `versement ${payoutId} en attente, NabooPay ne répond pas à son sujet`,
    payoutUnresolvedDetail: (payoutId: string) =>
      `versement ${payoutId} au résultat inconnu, NabooPay ne permet pas de le confirmer`,
    payoutNotRecordedDetail: (payoutId: string) =>
      `versement ${payoutId} dont le résultat n'a pas pu être enregistré, contactez l'équipe technique`,
    payoutReviewLongDetail: (payoutId: string, days: number) =>
      `versement ${payoutId} en vérification chez NabooPay depuis plus de ${days} jours, contactez leur support`,
    payoutInReviewDetail: (payoutId: string) =>
      `versement ${payoutId} en vérification chez NabooPay`,
    payoutDuplicateDetail: (payoutId: string, orderId: string) =>
      `versement ${payoutId} peut-être payé deux fois (référence NabooPay ${orderId}), contactez NabooPay`,
    payoutSecondOpenDetail: (payoutId: string, orderId: string | undefined) =>
      `versement ${payoutId} payé, mais un autre envoi n'est pas terminé (référence NabooPay ${orderId ?? "inconnue"}) et pourrait payer une deuxième fois, contactez NabooPay`,
    payoutBalanceLowDetail: (balance: string, count: number) =>
      `solde insuffisant (${balance}) pour ${count} versement(s) en attente`,
    payoutBalanceUnreadableDetail:
      "le solde du compte NabooPay est illisible depuis plus de 10 minutes, aucun versement ne part. Contactez l'équipe technique",
    payoutBalanceDriftDetail: (balance: string) => `solde (${balance}) inférieur aux fonds dus`,
    refundNoPhoneDetail: (net: string) =>
      `remboursement de ${net} impossible (cause supprimée)\u00a0: le donateur n'a pas de numéro`,
    deletionDonorPayoutBody: (title: string) =>
      `La cause «\u00a0${title}\u00a0» a été supprimée. Les fonds déjà collectés ont été versés à la structure, qui doit en justifier l'emploi.`,
    refundApprovedTitle: "Remboursement approuvé",
    refundApprovedBody: (title: string, net: string) =>
      `Votre demande de remboursement pour «\u00a0${title}\u00a0» est acceptée\u00a0: ${net} vous sont reversés sur votre numéro.`,
    refundRejectedTitle: "Remboursement refusé",
    refundRejectedBody: (title: string) =>
      `Votre demande de remboursement pour «\u00a0${title}\u00a0» n'a pas été retenue. Les fonds restent affectés à la cause.`,
    extensionApprovedTitle: "Prolongation accordée",
    extensionApprovedBody: (until: string) => `Votre échéance est repoussée au ${until}.`,
    extensionRefusedTitle: "Prolongation refusée",
    extensionRefusedBody: (reason: string) =>
      `Votre demande de prolongation a été refusée\u00a0: ${reason}`,
    extensionDonorBody: (title: string, until: string) =>
      `La date limite de «\u00a0${title}\u00a0» a été prolongée jusqu'au ${until}.`,
    payoutApprovedTitle: "Compte de réception validé",
    payoutApprovedBody:
      "Votre nouveau compte de réception des fonds est validé. Les versements reprennent.",
    payoutRefusedTitle: "Compte de réception refusé",
    payoutRefusedBody: (reason: string) =>
      `Votre nouveau compte de réception a été refusé\u00a0: ${reason}. L'ancien compte reste utilisé.`,
  },

  whatsapp: {
    contact: "Nous contacter sur WhatsApp",
    message: "Bonjour SUNUSOCIAL",
    aboutCause: (title: string) =>
      `Bonjour SUNUSOCIAL, je vous contacte au sujet de la cause «\u00a0${title}\u00a0».`,
    footer: "Un don en nature, une question\u00a0? Écrivez-nous sur WhatsApp.",
  },

  /** Moderation: S15 Choisir le Coup de cœur de la semaine (DB-6). */
  featuredPicker: {
    title: "Coup de cœur de la semaine",
    intro:
      "Choisissez une cause active à mettre en avant en tête du fil des donateurs. Une seule cause à la fois\u00a0: votre choix remplace le précédent.",
    current: "Coup de cœur actuel",
    none: "Aucun Coup de cœur pour le moment\u00a0: l'encadré est masqué dans le fil.",
    choose: "Choisir comme Coup de cœur",
    remove: "Retirer",
    isFeatured: "Coup de cœur",
    candidates: "Causes actives",
    noCandidates: "Aucune cause active pour le moment.",
    progress: (percent: number) => `${percent}\u00a0% atteint`,
    setDone: (title: string) => `«\u00a0${title}\u00a0» est le Coup de cœur de la semaine.`,
    clearDone: "Le Coup de cœur a été retiré.",
    backToQueues: "← Files de modération",
  },

  dates: {
    at: (date: string, time: string) => `${date} à ${time}`,
    months: [
      "janvier",
      "février",
      "mars",
      "avril",
      "mai",
      "juin",
      "juillet",
      "août",
      "septembre",
      "octobre",
      "novembre",
      "décembre",
    ],
  },

  spaces: {
    donorTitle: "Fil des causes",
    structureTitle: "Espace structure",
    hospitalTitle: "Espace hôpital",
    pending:
      "Votre dossier est en cours de vérification par notre équipe. Vous ne pouvez pas encore publier.",
    refused: (reason: string) => `Votre dossier a été refusé\u00a0: ${reason}`,
    approved: "Structure vérifiée.",
    approvedHospital: "Hôpital vérifié.",
    suspended:
      "Compte suspendu\u00a0: une preuve de réception est en retard. Vos causes sont masquées et vous ne pouvez pas en publier de nouvelles jusqu'à la levée de la suspension par la modération.",
    hello: (name: string) => `Bonjour ${name}`,
  },

  /** In-app notifications list (PARCOURS S06). */
  messages: {
    title: "Mes messages",
    empty: "Aucun message pour le moment.",
    view: "Voir",
    markAllRead: "Tout marquer comme lu",
  },

  /** Structure dashboard: the structure's own causes and their status timeline (PARCOURS S11–S14). */
  structureCauses: {
    heading: "Mes causes",
    new: "Publier une cause",
    newShort: "Nouvelle cause",
    empty: "Vous n'avez pas encore de cause. Publiez-en une pour commencer à collecter.",
    emptyApprovedCta: "Publier ma première cause",
    loading: "Chargement de vos causes…",
    refusalReason: (reason: string) => `Motif du refus\u00a0: ${reason}`,
    raisedOf: (raised: string, goal: string) => `${raised} collectés sur ${goal}`,
    donors: (count: number) => (count > 1 ? `${count} donateurs` : `${count} donateur`),
    edit: "Modifier",
    editResend: "Modifier et renvoyer",
    withdraw: "Retirer",
    withdrawTitle: "Retirer cette cause\u00a0?",
    withdrawBody: "Elle ne sera plus visible.",
    submitProof: "Publier la preuve",
    actionFailed: "L'action n'a pas abouti. Réessayez.",
    withdrawn: "Cause retirée.",
    requestDeletion: "Demander la suppression",
    deletionBody: "Un modérateur décidera du sort des fonds déjà collectés.",
    deletionReasonLabel: "Pourquoi supprimer cette cause\u00a0?",
    deletionSubmit: "Envoyer la demande",
    deletionRequested: "Demande de suppression envoyée. Un modérateur va l'examiner.",
    deletionPending: "Demande de suppression en attente de décision.",
    requestExtension: "Demander une prolongation",
    extensionDateLabel: "Nouvelle date limite",
    extensionReasonLabel: "Raison de la prolongation",
    extensionSubmit: "Envoyer la demande",
    extensionRequested: "Demande de prolongation envoyée. Un modérateur va l'examiner.",
    deleted: "Cause supprimée.",
    deletionReason: (reason: string) => `Cause supprimée par la modération\u00a0: ${reason}`,
    proofDue: (date: string) => `Preuve de réception à publier avant le ${date}.`,
    proofSubmitted: "Preuve envoyée, en attente de validation.",
    proofValidated: "Preuve validée.",
    proofEscalated: "La modération a demandé des compléments sur votre preuve.",
    requestProofDelay: "Demander un délai",
    proofDelayDateLabel: "Nouvelle échéance pour la preuve",
    proofDelayReasonLabel: "Raison du délai",
    proofDelayRequested: "Demande de délai envoyée. Un modérateur va l'examiner.",
    proofDelayPending: "Demande de délai en attente de décision.",
  },

  /** Payout-account change (S10, DT-5). */
  payoutChange: {
    heading: "Compte de réception des fonds",
    intro:
      "Pour changer votre numéro Orange Money ou Wave, confirmez le nouveau numéro par SMS. Un modérateur validera le changement\u00a0; les versements sont suspendus en attendant.",
    methodLabel: "Opérateur",
    numberLabel: "Nouveau numéro",
    holderLabel: "Nom du titulaire",
    sendCode: "Envoyer le code",
    codeLabel: "Code reçu par SMS",
    submit: "Enregistrer le changement",
    submitted: "Changement envoyé. Un modérateur doit le valider avant qu'il prenne effet.",
    pending: "Un changement de compte est en attente de validation par la modération.",
    currentLabel: "Compte actuel",
    pendingLabel: "Changement demandé",
    noAccount: "Aucun compte de réception enregistré.",
    account: (method: string, masked: string, holder: string) =>
      `${method} · ${masked} · ${holder}`,
  },

  /** Create-cause wizard (PARCOURS S11). */
  createCause: {
    title: "Publier une cause",
    intro: "Décrivez votre besoin. Votre cause sera vérifiée avant d'être publiée.",
    steps: ["Description", "Bannière", "Objectif"],
    next: "Continuer",
    back: "Retour",
    submit: "Envoyer en modération",
    submitting: "Envoi…",
    fields: {
      title: "Titre de la cause",
      titlePlaceholder: "Ex.\u00a0: Réfection de la toiture du dortoir",
      description: "Description",
      descriptionPlaceholder:
        "Expliquez le besoin, à qui il profite et comment les fonds seront utilisés.",
      category: "Catégorie",
      banner: "Image de bannière",
      bannerHint: "JPG, PNG ou WebP · 5 Mo max.",
      endType: "Condition de fin",
      endTypeDate: "À une date limite",
      endTypeGoal: "À l'objectif atteint (ou à la date limite)",
      goalAmount: "Objectif en FCFA",
      goalHint:
        "Indiquez le montant que vous voulez recevoir\u00a0: les frais sont retirés de chaque don avant qu'il soit compté. À la fin de la cause, vous recevez le montant collecté, même s'il est inférieur ou supérieur à l'objectif.",
      deadline: "Date limite",
      deadlineHint: (maxDays: number) => `Au plus ${maxDays} jours après aujourd'hui.`,
      urgency: "Marquer comme urgent",
    },
    uploading: "Envoi de l'image…",
    done: "Cause envoyée en modération. Vous serez prévenu après vérification.",
  },

  /** Proof dossier (PARCOURS S24): submission by the structure, gallery for all. */
  proof: {
    title: "Publier la preuve de réception",
    intro: (min: number) =>
      `Ajoutez au moins ${min} fichiers (photos, vidéo, facture, bon de livraison), un compte rendu et le détail des dépenses.`,
    report: "Compte rendu",
    reportPlaceholder: "Décrivez ce qui a été reçu et distribué, quand et à qui.",
    items: "Fichiers",
    itemCount: (count: number, min: number) => `${count} / ${min} fichiers minimum`,
    addItem: "Ajouter un fichier",
    removeItem: "Retirer",
    itemKind: {
      photo: "Photo",
      video: "Vidéo",
      invoice: "Facture",
      delivery_note: "Bon de livraison",
    } satisfies Record<ProofItemKind, string>,
    caption: "Légende (facultatif)",
    supplier: "Fournisseur",
    ref: "Référence du document",
    spend: "Utilisation des fonds",
    spendLabel: "Poste de dépense",
    spendAmount: "Montant (FCFA)",
    addSpend: "Ajouter une ligne",
    submit: "Envoyer la preuve",
    submitting: "Envoi…",
    sent: "Preuve envoyée, en attente de validation.",
    flaggedNotice: (count: number) =>
      `${count} élément${count > 1 ? "s" : ""} signalé${count > 1 ? "s" : ""} automatiquement\u00a0: le modérateur les vérifiera.`,
    gallery: "Dossier de réception",
    reportHeading: "Compte rendu",
    spendHeading: "Utilisation des fonds",
    flagBadge: "Signalé",
    viewProof: "Voir la preuve",
    pending: "La preuve de cette cause n'est pas encore validée.",
    empty: "Aucune preuve validée pour le moment.",
  },

  /** French reasons for the automatic proof flags (DT-13). Advisory; the moderator decides. */
  proofFlags: {
    duplicateImage: "Image identique à une photo déjà publiée.",
    exifMissing: "La date de prise de vue de la photo est absente.",
    exifOld: "La photo a été prise avant la création de la cause.",
    invoiceReused: "Cette référence de facture a déjà été utilisée.",
    spendMismatch: (spend: string, net: string) =>
      `Le total des dépenses (${spend}) s'écarte de plus de 5\u00a0% du montant reçu (${net}).`,
  },

  // One SMS each, at most 160 characters (lib/sms/text.ts): names and titles are shortened to fit.
  sms: {
    bloodAlert: (hospital: string, groups: string, level: string, communes: string[]) => {
      const render = (place: string) => (name: string) =>
        `SUNUSOCIAL\u00a0: ${name} recherche du sang ${groups} (${level}) à ${place}. Répondez sur sunusocial.sn/sang`;
      const all = render(communes.join(", "))(hospital);
      if (communes.length < 2 || fitsInSms(all))
        return fitSms(render(communes.join(", ")), hospital);
      return fitSms(render(`${communes[0]} et ${communes.length - 1} autres`), hospital);
    },
    bloodReminder: (hospital: string, slot: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: rappel, vous êtes attendu ${slot} à ${name} pour donner votre sang. Merci\u00a0!`,
        hospital,
      ),
    bloodClosed: (hospital: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: l'alerte de ${name} est terminée, vous n'avez plus besoin de venir. Merci pour votre élan\u00a0!`,
        hospital,
      ),
    /** The hospital's own words when they fit, otherwise where to read them. */
    bloodThanks: (hospital: string, message: string) =>
      fitsInSms(message)
        ? message
        : fitSms(
            (name) =>
              `SUNUSOCIAL\u00a0: ${name} vous remercie pour votre don de sang. Lisez son message sur sunusocial.sn/sang`,
            hospital,
          ),
    code: (code: string) =>
      `SUNUSOCIAL\u00a0: votre code est ${code}. Il expire dans 10 minutes. Ne le communiquez à personne.`,
    accountExists:
      "SUNUSOCIAL\u00a0: un compte donateur existe déjà avec ce numéro. Connectez-vous, ou utilisez «\u00a0Mot de passe oublié\u00a0».",
    structureApproved: (structure: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: ${name} est vérifiée. Vous pouvez publier vos causes depuis votre espace.`,
        structure,
      ),
    fundsReleased: (title: string, amount: string, days: number) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: fonds versés pour «\u00a0${name}\u00a0»\u00a0: ${amount} sur votre compte de réception. Preuve à publier sous ${days} jours.`,
        title,
      ),
    refundApproved: (title: string, amount: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: votre don à «\u00a0${name}\u00a0» est remboursé\u00a0: ${amount} vous sont envoyés.`,
        title,
      ),
    causeDeletedRefund: (title: string, amount: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: la cause «\u00a0${name}\u00a0» a été supprimée. ${amount} vous sont remboursés.`,
        title,
      ),
    proofPublished: (title: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: la preuve de réception de «\u00a0${name}\u00a0» est publiée. Consultez-la sur sunusocial.sn/profil`,
        title,
      ),
    proofReminder: (title: string, date: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: la preuve de «\u00a0${name}\u00a0» était attendue le ${date}. Publiez-la depuis votre espace pour lever la suspension.`,
        title,
      ),
    suspensionLifted: (structure: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: la suspension de ${name} est levée. Vos causes sont de nouveau visibles.`,
        structure,
      ),
    lateRefund: (title: string, net: string) =>
      fitSms(
        (name) =>
          `SUNUSOCIAL\u00a0: «\u00a0${name}\u00a0» était clôturée à l'arrivée de votre paiement. ${net} remboursés sur ce numéro. Autres causes\u00a0: sunusocial.sn/causes`,
        title,
      ),
  },

  email: {
    resetSubject: "SUNUSOCIAL — Réinitialisation de votre mot de passe",
    resetBody: (link: string) =>
      `Bonjour,\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 30 minutes, utilisable une seule fois)\u00a0:\n${link}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message.\n\nL'équipe SUNUSOCIAL`,
    welcomeModeratorSubject: "SUNUSOCIAL — Votre accès modérateur",
    welcomeModeratorBody: (link: string) =>
      `Bonjour,\n\nUn accès modérateur SUNUSOCIAL a été créé pour vous. Choisissez votre mot de passe avec ce lien (valable 30 minutes)\u00a0:\n${link}\n\nL'équipe SUNUSOCIAL`,
  },

  /** Route-level loading, error and not-found screens (Sprint 8). */
  states: {
    loading: "Chargement de la page…",
    errorTitle: "Quelque chose s'est mal passé",
    errorBody:
      "Cette page n'a pas pu s'afficher. Vos données ne sont pas perdues\u00a0: réessayez.",
    retry: "Réessayer",
    notFoundTitle: "Page introuvable",
    notFoundBody: "Le lien est peut-être incorrect, ou la page n'existe plus.",
    backHome: "Retour à l'accueil",
  },

  errors: {
    generic: "Une erreur est survenue. Veuillez réessayer.",
    network: "Connexion impossible. Vérifiez votre réseau et réessayez.",
    required: "Ce champ est obligatoire.",
    invalidPhone: "Numéro de téléphone invalide.",
    invalidRegion: "Choisissez une région de la liste.",
    invalidCommune: "Choisissez une commune de la région.",
    amountTooLow: (min: string) => `Le don minimum est de ${min}.`,
    amountNotInteger: "Le montant doit être un nombre entier de FCFA.",
    invalidEmail: "Adresse e-mail invalide.",
    invalidName: "Saisissez un nom de 2 à 120 caractères.",
    passwordTooShort: (min: number) => `Le mot de passe doit comporter au moins ${min} caractères.`,
    phoneTaken: "Ce numéro est déjà utilisé.",
    emailTaken: "Cette adresse e-mail est déjà utilisée.",
    otpInvalid: "Code incorrect ou expiré.",
    otpLocked: "Trop d'essais. Demandez un nouveau code.",
    otpRateLimited: "Trop de codes demandés. Réessayez dans quelques minutes.",
    otpCooldown: (seconds: number) => `Patientez ${seconds}\u00a0s avant de redemander un code.`,
    smsUnavailable: "L'envoi de SMS est momentanément indisponible. Réessayez plus tard.",
    invalidCredentials: "Identifiant ou mot de passe incorrect.",
    tooManyAttempts: "Trop de tentatives. Réessayez dans quelques minutes.",
    notAuthenticated: "Connectez-vous pour continuer.",
    forbidden: "Vous n'avez pas accès à cette page.",
    mfaRequired: "Saisissez le code reçu par SMS pour continuer.",
    accountDisabled: "Ce compte est bloqué. Contactez SUNUSOCIAL sur WhatsApp.",
    receiptRequired: "Ajoutez votre récépissé ou agrément.",
    bannerRequired: "Ajoutez une image de bannière.",
    receiptInvalid: "Le document doit être un PDF, JPG ou PNG de 5 Mo maximum.",
    payoutRequired: "Indiquez le compte de réception des fonds.",
    resetLinkInvalid: "Ce lien est invalide ou a expiré. Demandez-en un nouveau.",
    rateLimited: "Trop de demandes. Réessayez dans quelques minutes.",
    causeNotOpen: "Cette cause n'accepte plus de dons.",
    causeNotFound: "Cette cause n'existe plus.",
    donationNotFound: "Ce don est introuvable.",
    paymentUnavailable:
      "Le paiement est momentanément indisponible. Réessayez dans quelques minutes.",
    simulatorOff: "Le simulateur de paiement n'est pas disponible ici.",
    causeNotEligible:
      "Cette cause ne peut pas être choisie\u00a0: elle doit être active et publiée par une structure vérifiée.",
    uploadMissing: "Le fichier n'a pas été reçu. Réessayez l'envoi.",
    uploadInvalid: "Fichier refusé\u00a0: vérifiez le format et la taille autorisés.",
    structureNotApproved:
      "Votre structure doit être validée par notre équipe avant de publier une cause.",
    hospitalNotApproved:
      "Votre hôpital doit être validé par notre équipe avant d'émettre une alerte.",
    alertNotFound: "Alerte introuvable.",
    alertClosed: "Cette alerte est terminée.",
    alertRateLimited: "Trop d'alertes en une heure. Réessayez plus tard.",
    alertGroupsRequired: "Choisissez au moins un groupe sanguin, ou «\u00a0Tous groupes\u00a0».",
    alertUnitsInvalid: "Indiquez un nombre de poches entre 1 et 500.",
    alertCommunesRequired: "Choisissez au moins une commune de votre région.",
    alertChannelRequired: "Choisissez au moins un canal d'envoi.",
    communeOutsideRegion: "Cette commune n'est pas dans la région de votre hôpital.",
    bloodNotOptedIn: "Activez les alertes don de sang dans votre profil pour répondre.",
    notCompatible: "Cette alerte ne recherche pas votre groupe sanguin.",
    alreadyResponded: "Vous avez déjà confirmé votre venue pour cette alerte.",
    slotInvalid: "Ce créneau n'est plus disponible. Choisissez-en un autre.",
    responseNotFound: "Réponse introuvable.",
    responseNotActive: "Ce donneur n'est plus attendu pour cette alerte.",
    donationAlreadyConfirmed: "Ce don est déjà confirmé.",
    donatedTypeRequired: "Indiquez le groupe sanguin constaté sur place.",
    cancelTooLate: "Il est trop tard pour annuler cette venue.",
    thanksNotAllowed:
      "Le remerciement n'est possible qu'après la clôture (ou l'objectif atteint), une seule fois, et s'il y a au moins un don confirmé.",
    thanksLength: (min: number, max: number) =>
      `Le message doit comporter entre ${min} et ${max} caractères.`,
    stockInvalid: "Indiquez un nombre entier de poches entre 0 et 9999.",
    closeReasonRequired: "Indiquez le motif de la clôture.",
    structureAlreadyDecided: "Cette structure a déjà été traitée.",
    causeTitleInvalid: "Le titre doit comporter entre 4 et 120 caractères.",
    causeDescriptionInvalid: "La description doit comporter au moins 20 caractères.",
    causeGoalInvalid: "Indiquez un objectif en FCFA (nombre entier supérieur à 0).",
    causeDeadlineInvalid: (maxDays: number) =>
      `La date limite doit être dans le futur et au plus dans ${maxDays} jours.`,
    causeNotEditable:
      "Seules les causes en modération ou refusées peuvent être modifiées pour le moment.",
    causeNotWithdrawable:
      "Cette cause ne peut plus être retirée\u00a0: elle a déjà reçu des dons ou n'est plus en modération.",
    proofItemsTooFew: (min: number) => `Ajoutez au moins ${min} fichiers.`,
    proofReportTooShort: "Le compte rendu doit comporter au moins 10 caractères.",
    proofAmountInvalid: "Chaque montant doit être un entier en FCFA, supérieur ou égal à 0.",
    proofNotDue: "Une preuve n'est attendue qu'après le versement des fonds à votre structure.",
    proofAlreadySubmitted: "Une preuve a déjà été envoyée pour cette cause.",
    deletionReasonRequired: "Expliquez pourquoi cette cause doit être supprimée.",
    causeNotDeletable:
      "Seule une cause active ayant reçu des dons passe par une demande de suppression.",
    deletionAlreadyRequested: "Une demande de suppression est déjà en cours pour cette cause.",
    deletionAlreadyDecided: "Cette demande de suppression a déjà été traitée.",
    deletionFundsReleased:
      "Les fonds de cette cause ont déjà été versés\u00a0: elle ne peut plus être supprimée. Maintenez-la en expliquant pourquoi.",
    fundOutcomeRequired: "Choisissez le sort des fonds (remboursement ou versement).",
    payoutChangePending:
      "Un changement de compte de réception est en cours\u00a0: le versement est bloqué en attendant.",
    refundReasonRequired: "Indiquez le motif de votre demande de remboursement.",
    refundNotEligible:
      "Ce don ne peut plus être remboursé\u00a0: les fonds ont été versés ou la cause est close.",
    refundPhoneRequired: "Indiquez le numéro sur lequel recevoir le remboursement.",
    refundCodeRequired: "Confirmez ce numéro avec le code reçu par SMS.",
    refundAlreadyDecided: "Cette demande de remboursement a déjà été traitée.",
    extensionReasonRequired: "Expliquez la raison de votre demande de prolongation.",
    extensionNotAllowed: "Cette échéance ne peut pas être prolongée.",
    extensionAlreadyPending: "Une demande de prolongation est déjà en cours pour cette échéance.",
    notSuspended: "Cette structure n'est pas suspendue.",
    noLateProof: "Aucune preuve n'est en retard pour cette structure.",
    reminderTooSoon: "Un rappel vient déjà d'être envoyé à cette structure. Réessayez plus tard.",
    proofStillLate:
      "Une preuve est encore en retard\u00a0: validez-la ou accordez un délai avant de lever la suspension.",
    extensionStale:
      "Cette demande n'est plus applicable\u00a0: l'échéance ou le statut a changé. Demandez une nouvelle prolongation.",
    extensionDateInvalid: (maxDays: number) =>
      `La nouvelle date doit être dans le futur, après l'échéance actuelle et au plus ${maxDays} jours après.`,
    extensionAlreadyDecided: "Cette demande de prolongation a déjà été traitée.",
    payoutChangeAlreadyPending: "Un changement de compte est déjà en attente de validation.",
    noPayoutChangePending: "Aucun changement de compte n'est en attente pour cette structure.",
  },
} as const;

export type Strings = typeof fr;
