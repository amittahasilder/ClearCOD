export interface TranslationDictionary {
  readonly common: {
    readonly skipToMain: string;
    readonly home: string;
    readonly exploreDemo: string;
    readonly login: string;
    readonly register: string;
    readonly logout: string;
    readonly signingOut: string;
    readonly account: string;
    readonly publicDemo: string;
    readonly dashboard: string;
    readonly cancel: string;
    readonly confirm: string;
    readonly close: string;
    readonly save: string;
    readonly reset: string;
    readonly search: string;
    readonly searchPlaceholder: string;
    readonly noResults: string;
    readonly loading: string;
    readonly showPassword: string;
    readonly hidePassword: string;
    readonly show: string;
    readonly hide: string;
    readonly restricted: string;
    readonly openMenu: string;
    readonly closeMenu: string;
    readonly switchLanguage: string;
    readonly switchTheme: string;
    readonly themeLight: string;
    readonly themeDark: string;
    readonly themeSystem: string;
    readonly preferencesUpdated: string;
    readonly commandPaletteHint: string;
    readonly syntheticDataNotice: string;
    readonly bangladesh: string;
  };
  readonly nav: {
    readonly productPreview: string;
    readonly howItWorks: string;
    readonly benefits: string;
    readonly overview: string;
    readonly orders: string;
    readonly shipments: string;
    readonly couriers: string;
    readonly reconciliation: string;
    readonly discrepancies: string;
    readonly settlements: string;
    readonly receipts: string;
    readonly paymentReconciliation: string;
    readonly importData: string;
    readonly reports: string;
    readonly team: string;
    readonly preferences: string;
    readonly activeWorkspace: string;
    readonly switchWorkspace: string;
  };
  readonly roles: {
    readonly OWNER: string;
    readonly ADMIN: string;
    readonly FINANCE: string;
    readonly OPERATIONS: string;
    readonly VIEWER: string;
  };
  readonly statuses: {
    readonly MATCHED: string;
    readonly MATCHED_AMOUNT: string;
    readonly VARIANCE: string;
    readonly PENDING: string;
    readonly CONFIRMED: string;
    readonly PARTIAL: string;
    readonly DISPUTED: string;
    readonly DELIVERED: string;
    readonly PARTIAL_DELIVERED: string;
    readonly RETURNED: string;
    readonly CANCELLED: string;
    readonly IN_TRANSIT: string;
    readonly OPEN: string;
    readonly UNDER_REVIEW: string;
    readonly RESOLVED: string;
    readonly DRAFT: string;
    readonly FINALIZED: string;
    readonly ACTIVE: string;
    readonly INACTIVE: string;
    readonly VERIFIED: string;
    readonly READY: string;
    readonly SETUP_REQUIRED: string;
  };
  readonly landing: {
    readonly badge: string;
    readonly heroTitle: string;
    readonly heroSubtitle: string;
    readonly heroSecondaryCta: string;
    readonly builtFor: string;
    readonly roleOwners: string;
    readonly roleApparel: string;
    readonly roleOps: string;
    readonly roleFinance: string;
    readonly previewEyebrow: string;
    readonly previewTitle: string;
    readonly previewSubtitle: string;
    readonly workflowEyebrow: string;
    readonly workflowTitle: string;
    readonly workflowSubtitle: string;
    readonly step1Title: string;
    readonly step1Desc: string;
    readonly step2Title: string;
    readonly step2Desc: string;
    readonly step3Title: string;
    readonly step3Desc: string;
    readonly benefitsEyebrow: string;
    readonly benefitsTitle: string;
    readonly benefitsSubtitle: string;
    readonly benefit1Audience: string;
    readonly benefit1Title: string;
    readonly benefit1Desc: string;
    readonly benefit2Audience: string;
    readonly benefit2Title: string;
    readonly benefit2Desc: string;
    readonly benefit3Audience: string;
    readonly benefit3Title: string;
    readonly benefit3Desc: string;
    readonly benefit4Audience: string;
    readonly benefit4Title: string;
    readonly benefit4Desc: string;
    readonly ctaEyebrow: string;
    readonly ctaTitle: string;
    readonly ctaSubtitle: string;
    readonly ctaPrimary: string;
    readonly ctaSecondary: string;
    readonly footerSummary: string;
    readonly footerNote: string;
    readonly footerRights: string;
  };
  readonly auth: {
    readonly signInEyebrow: string;
    readonly signInTitle: string;
    readonly signInSubtitle: string;
    readonly emailLabel: string;
    readonly passwordLabel: string;
    readonly confirmPasswordLabel: string;
    readonly fullNameLabel: string;
    readonly forgotPassword: string;
    readonly signInButton: string;
    readonly signingInButton: string;
    readonly noAccount: string;
    readonly createAccount: string;
    readonly registerEyebrow: string;
    readonly registerTitle: string;
    readonly registerSubtitle: string;
    readonly registerButton: string;
    readonly creatingAccount: string;
    readonly haveAccount: string;
    readonly forgotEyebrow: string;
    readonly forgotTitle: string;
    readonly forgotSubtitle: string;
    readonly sendResetLink: string;
    readonly sendingResetLink: string;
    readonly backToSignIn: string;
    readonly resetEyebrow: string;
    readonly resetTitle: string;
    readonly resetSubtitle: string;
    readonly resetButton: string;
    readonly resettingButton: string;
    readonly verifyEyebrow: string;
    readonly verifyTitle: string;
    readonly verifySubtitle: string;
    readonly resendVerification: string;
    readonly invalidCredentials: string;
    readonly unverifiedEmail: string;
    readonly tooManyAttempts: string;
    readonly authServiceUnavailable: string;
    readonly accountEyebrow: string;
    readonly accountTitle: string;
    readonly accountSubtitle: string;
    readonly openDashboard: string;
    readonly footerNotice: string;
    readonly footerSynthetic: string;
  };
  readonly preferences: {
    readonly title: string;
    readonly subtitle: string;
    readonly appearanceLabel: string;
    readonly appearanceHint: string;
    readonly languageLabel: string;
    readonly languageHint: string;
    readonly savedLocallyNote: string;
  };
  readonly commandPalette: {
    readonly title: string;
    readonly inputPlaceholder: string;
    readonly groupNavigation: string;
    readonly groupRecords: string;
    readonly groupPreferences: string;
    readonly searching: string;
    readonly emptyQueryHint: string;
    readonly noMatches: string;
    readonly footerNavigate: string;
    readonly footerSelect: string;
    readonly footerClose: string;
    readonly searchError: string;
    readonly entityOrder: string;
    readonly entityShipment: string;
    readonly entityCourier: string;
    readonly entitySettlement: string;
    readonly entityReceipt: string;
    readonly entityDiscrepancy: string;
  };
  readonly demo: {
    readonly badge: string;
    readonly title: string;
    readonly subtitle: string;
    readonly resetDemo: string;
    readonly resetConfirmTitle: string;
    readonly resetConfirmBody: string;
    readonly resetConfirmAction: string;
    readonly exportCsv: string;
    readonly sectionOverview: string;
    readonly sectionComparison: string;
    readonly sectionShipments: string;
    readonly sectionVariance: string;
    readonly sectionReceipts: string;
    readonly sectionAddReceipt: string;
    readonly kpiExpected: string;
    readonly kpiReported: string;
    readonly kpiConfirmed: string;
    readonly kpiAwaiting: string;
    readonly kpiVariance: string;
    readonly chartTitle: string;
    readonly chartSubtitle: string;
    readonly chartBadge: string;
    readonly chartExpectedLabel: string;
    readonly chartExpectedSub: string;
    readonly chartReportedLabel: string;
    readonly chartReportedSub: string;
    readonly chartConfirmedLabel: string;
    readonly chartConfirmedSub: string;
    readonly chartVarianceTitle: string;
    readonly chartVarianceDesc: string;
    readonly chartAwaitingTitle: string;
    readonly chartAwaitingDesc: string;
    readonly filterAll: string;
    readonly filterDelivered: string;
    readonly filterReturned: string;
    readonly searchShipmentsPlaceholder: string;
    readonly receiptRecordedToast: string;
    readonly demoResetToast: string;
    readonly csvExportedToast: string;
  };
  readonly dashboard: {
    readonly overviewEyebrow: string;
    readonly workspaceActive: string;
    readonly manageTeam: string;
    readonly workspaceHandle: string;
    readonly yourRole: string;
    readonly countryCurrency: string;
    readonly timezone: string;
    readonly emptyOrders: string;
    readonly emptyStatements: string;
    readonly emptyReceipts: string;
    readonly emptyAwaiting: string;
    readonly quickSearchButton: string;
  };
}

export const en: TranslationDictionary = {
  common: {
    skipToMain: "Skip to main content",
    home: "Home",
    exploreDemo: "Explore Demo",
    login: "Login",
    register: "Register",
    logout: "Sign Out",
    signingOut: "Signing out…",
    account: "Account",
    publicDemo: "Public Demo",
    dashboard: "Dashboard",
    cancel: "Cancel",
    confirm: "Confirm",
    close: "Close",
    save: "Save",
    reset: "Reset",
    search: "Search",
    searchPlaceholder: "Search orders, shipments, receipts…",
    noResults: "No matching records found.",
    loading: "Loading…",
    showPassword: "Show password",
    hidePassword: "Hide password",
    show: "Show",
    hide: "Hide",
    restricted: "Restricted",
    openMenu: "Open navigation menu",
    closeMenu: "Close navigation menu",
    switchLanguage: "Select language",
    switchTheme: "Select theme mode",
    themeLight: "Light",
    themeDark: "Dark",
    themeSystem: "System",
    preferencesUpdated: "Preferences updated.",
    commandPaletteHint: "Quick search & commands",
    syntheticDataNotice: "Synthetic demonstration data — no real financial posting.",
    bangladesh: "Bangladesh",
  },
  nav: {
    productPreview: "Product Preview",
    howItWorks: "How It Works",
    benefits: "Benefits",
    overview: "Overview",
    orders: "Orders",
    shipments: "Shipments",
    couriers: "Couriers",
    reconciliation: "Reconciliation",
    discrepancies: "Discrepancies",
    settlements: "Settlements",
    receipts: "Receipts",
    paymentReconciliation: "Payment Reconciliation",
    importData: "Import Data",
    reports: "Reports",
    team: "Team",
    preferences: "Preferences",
    activeWorkspace: "Active Workspace",
    switchWorkspace: "Switch active workspace",
  },
  roles: {
    OWNER: "Owner",
    ADMIN: "Admin",
    FINANCE: "Finance",
    OPERATIONS: "Operations",
    VIEWER: "Viewer",
  },
  statuses: {
    MATCHED: "Matched",
    MATCHED_AMOUNT: "Matched Amount",
    VARIANCE: "Variance",
    PENDING: "Pending",
    CONFIRMED: "Confirmed",
    PARTIAL: "Partial",
    DISPUTED: "Disputed",
    DELIVERED: "Delivered",
    PARTIAL_DELIVERED: "Partial Delivered",
    RETURNED: "Returned",
    CANCELLED: "Cancelled",
    IN_TRANSIT: "In Transit",
    OPEN: "Open",
    UNDER_REVIEW: "Under Review",
    RESOLVED: "Resolved",
    DRAFT: "Draft",
    FINALIZED: "Finalized",
    ACTIVE: "Active",
    INACTIVE: "Inactive",
    VERIFIED: "Verified",
    READY: "Ready",
    SETUP_REQUIRED: "Setup Required",
  },
  landing: {
    badge: "COD Settlement Reconciliation for Bangladesh Ecommerce",
    heroTitle: "Know What Your Courier Owes You.",
    heroSubtitle:
      "Compare dispatched COD orders against courier settlement statements and payout receipts to catch missing remittances, fee deductions, and unrecorded returns before they slip through the cracks.",
    heroSecondaryCta: "See How It Works",
    builtFor: "Built for ecommerce teams handling high-volume COD payouts",
    roleOwners: "Online Store Owners",
    roleApparel: "Apparel Sellers",
    roleOps: "Operations Managers",
    roleFinance: "Finance Teams",
    previewEyebrow: "Product Preview",
    previewTitle: "Clear visibility from parcel dispatch to confirmed bank receipt",
    previewSubtitle:
      "Track expected net COD, courier-reported payouts, and confirmed bank deposits side by side using exact integer poisha arithmetic.",
    workflowEyebrow: "How It Works",
    workflowTitle: "Three structured steps to close every COD settlement cycle",
    workflowSubtitle:
      "Replace error-prone spreadsheets with an auditable reconciliation workflow built for multi-courier operations.",
    step1Title: "Import records",
    step1Desc:
      "Bring your order dispatch log, courier COD settlement statements, and payout deposit records into one consistent workspace instead of piecing together scattered spreadsheets.",
    step2Title: "Review differences",
    step2Desc:
      "Surface order-by-order discrepancies immediately—spot short COD remittances, unexpected weight or delivery charges, unrecorded returns, and missing payout lines.",
    step3Title: "Confirm receipts",
    step3Desc:
      "Match approved courier settlement totals against actual bank or merchant account receipts so your operations and finance teams close every cycle with clarity.",
    benefitsEyebrow: "Who It Helps",
    benefitsTitle: "Designed for every stakeholder in the COD payout chain",
    benefitsSubtitle:
      "Role-based access ensures operations, finance, and leadership see exactly what they need without exposing sensitive records.",
    benefit1Audience: "Online Ecommerce Store Owners",
    benefit1Title: "See exact cash owed across every courier batch",
    benefit1Desc:
      "Cash-on-delivery payouts arrive bundled and delayed after multiple deductions. Structured reconciliation turns opaque lump-sum deposits back into order-level accountability.",
    benefit2Audience: "Apparel & Fashion Sellers",
    benefit2Title: "Keep high-return and partial-delivery fees transparent",
    benefit2Desc:
      "Apparel orders frequently involve size exchanges, partial deliveries, and return charges. Comparing courier deductions against warehouse return records protects thin unit margins.",
    benefit3Audience: "Operations Managers",
    benefit3Title: "Resolve courier disputes with parcel-level evidence",
    benefit3Desc:
      "Instead of manually cross-checking hundreds of consignment numbers, operations teams get a clear list of flagged parcel IDs and exact variance amounts to follow up on.",
    benefit4Audience: "Finance Teams",
    benefit4Title: "Maintain an audit-ready COD receivable ledger",
    benefit4Desc:
      "Separate expected COD revenue, courier service fees, pending receivables, and confirmed bank receipts cleanly—reducing end-of-month reconciliation friction.",
    ctaEyebrow: "Interactive Sandbox",
    ctaTitle: "Test the COD reconciliation workflow right now",
    ctaSubtitle:
      "Explore realistic synthetic settlement data, record a simulated bank receipt, inspect variance breakdowns, and export reconciliation CSVs—no sign-up required.",
    ctaPrimary: "Open Interactive Demo",
    ctaSecondary: "Sign In to Workspace",
    footerSummary:
      "Multi-tenant COD settlement reconciliation starter kit and synthetic-data FinTech prototype.",
    footerNote:
      "All sample figures shown in public views are synthetic demonstration data.",
    footerRights: "All rights reserved.",
  },
  auth: {
    signInEyebrow: "Workspace Sign In",
    signInTitle: "Sign in to your account",
    signInSubtitle:
      "Enter your credentials to access your verified workspace and reconciliation tools.",
    emailLabel: "Email address",
    passwordLabel: "Password",
    confirmPasswordLabel: "Confirm password",
    fullNameLabel: "Full name",
    forgotPassword: "Forgot password?",
    signInButton: "Sign in",
    signingInButton: "Signing in…",
    noAccount: "Need an account?",
    createAccount: "Create account",
    registerEyebrow: "Create Account",
    registerTitle: "Create your account",
    registerSubtitle:
      "Register with a verified email address to set up or join a tenant workspace.",
    registerButton: "Create account",
    creatingAccount: "Creating account…",
    haveAccount: "Already have an account?",
    forgotEyebrow: "Password Recovery",
    forgotTitle: "Reset your password",
    forgotSubtitle:
      "Enter your registered email address and we will send a time-limited password reset link.",
    sendResetLink: "Send reset link",
    sendingResetLink: "Sending link…",
    backToSignIn: "Back to sign in",
    resetEyebrow: "New Password",
    resetTitle: "Choose a new password",
    resetSubtitle: "Enter a strong password to complete your account recovery.",
    resetButton: "Update password",
    resettingButton: "Updating password…",
    verifyEyebrow: "Email Verification",
    verifyTitle: "Verify your email address",
    verifySubtitle:
      "Email verification is required before accessing workspace dashboards.",
    resendVerification: "Resend verification email",
    invalidCredentials: "Invalid email or password.",
    unverifiedEmail: "Please verify your email address before signing in.",
    tooManyAttempts: "Too many login attempts. Please wait a moment and try again.",
    authServiceUnavailable:
      "Unable to reach the authentication service. Please try again.",
    accountEyebrow: "Authenticated Session",
    accountTitle: "Account & Preferences",
    accountSubtitle:
      "Verified session, workspace memberships, appearance, and language settings.",
    openDashboard: "Open Dashboard",
    footerNotice: "Development & starter-kit authentication environment.",
    footerSynthetic:
      "Synthetic test accounts only — isolated email verification active.",
  },
  preferences: {
    title: "Appearance & Language Preferences",
    subtitle:
      "Customize your color theme and interface language. Preferences are saved locally and applied immediately without losing your current page.",
    appearanceLabel: "Color Theme",
    appearanceHint: "Switch between Light, Dark, or follow your operating system.",
    languageLabel: "Interface Language",
    languageHint:
      "Merchant records, consignment IDs, and API error codes always remain unmodified.",
    savedLocallyNote: "Saved automatically in your browser.",
  },
  commandPalette: {
    title: "Command Palette & Global Search",
    inputPlaceholder:
      "Jump to a page, switch theme/language, or search workspace records…",
    groupNavigation: "Workspace & Pages",
    groupRecords: "Authorized Workspace Records",
    groupPreferences: "Quick Appearance & Language",
    searching: "Searching authorized workspace records…",
    emptyQueryHint:
      "Type at least 2 characters to search orders, shipments, couriers, settlements, receipts, or discrepancies.",
    noMatches: "No matching commands or authorized records found.",
    footerNavigate: "Navigate",
    footerSelect: "Open",
    footerClose: "Close",
    searchError: "Search is available when signed into an active workspace.",
    entityOrder: "Order",
    entityShipment: "Shipment",
    entityCourier: "Courier",
    entitySettlement: "Settlement",
    entityReceipt: "Receipt",
    entityDiscrepancy: "Discrepancy",
  },
  demo: {
    badge: "Interactive Synthetic Sandbox",
    title: "COD Settlement Reconciliation Demo",
    subtitle:
      "Inspect a realistic sample courier batch, verify exact poisha totals, add a simulated bank receipt, and export reconciliation CSVs.",
    resetDemo: "Reset Demo",
    resetConfirmTitle: "Reset synthetic demo data?",
    resetConfirmBody:
      "This will clear any simulated receipts you added and restore the original sample settlement batch (1 initial receipt of BDT 1,800).",
    resetConfirmAction: "Reset Demo Data",
    exportCsv: "Export CSV",
    sectionOverview: "Overview",
    sectionComparison: "Comparison",
    sectionShipments: "Shipments",
    sectionVariance: "Variance Details",
    sectionReceipts: "Receipt History",
    sectionAddReceipt: "Add Receipt",
    kpiExpected: "Expected Settlement",
    kpiReported: "Courier-Reported",
    kpiConfirmed: "Confirmed Receipts",
    kpiAwaiting: "Awaiting Confirmation",
    kpiVariance: "Batch Variance",
    chartTitle: "Settlement Comparison",
    chartSubtitle:
      "Visual comparison of expected settlement, courier statement total, and confirmed merchant receipts.",
    chartBadge: "Integer poisha calculation",
    chartExpectedLabel: "Expected Settlement",
    chartExpectedSub: "Total COD minus delivery & return charges",
    chartReportedLabel: "Courier-Reported Settlement",
    chartReportedSub: "Statement total reported by sample courier",
    chartConfirmedLabel: "Merchant-Confirmed Receipts",
    chartConfirmedSub: "Deposits recorded in merchant receipt history",
    chartVarianceTitle: "Batch-Level Settlement Variance",
    chartVarianceDesc:
      "Gap between Expected Settlement and Courier-Reported Settlement. Tracked separately from bank receipt confirmation.",
    chartAwaitingTitle: "Awaiting Receipt Confirmation",
    chartAwaitingDesc:
      "Gap between Courier-Reported Settlement and Merchant-Confirmed Receipts. Drops to BDT 0 once reported payout receipts are recorded.",
    filterAll: "All",
    filterDelivered: "Delivered",
    filterReturned: "Returned",
    searchShipmentsPlaceholder: "Search order ID, consignment, or customer…",
    receiptRecordedToast: "Simulated receipt recorded in sandbox.",
    demoResetToast: "Demo restored to original synthetic batch.",
    csvExportedToast: "Reconciliation CSV downloaded.",
  },
  dashboard: {
    overviewEyebrow: "Workspace Overview",
    workspaceActive: "Workspace Active",
    manageTeam: "Manage Team",
    workspaceHandle: "Workspace Handle",
    yourRole: "Your Role",
    countryCurrency: "Country & Currency",
    timezone: "Timezone",
    emptyOrders: "No orders imported yet",
    emptyStatements: "No settlement statements yet",
    emptyReceipts: "No receipts recorded yet",
    emptyAwaiting: "Available after first import",
    quickSearchButton: "Search…",
  },
};
