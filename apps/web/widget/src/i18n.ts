export type Lang = "ar" | "en";

/** UI copy shipped inside the bundle. Arabic is written as Arabic, not a word-by-word translation. */
export const STRINGS = {
  ar: {
    open: "افتح المحادثة",
    unread: "ردود جديدة من فريقنا",
    close: "إغلاق المحادثة",
    title: "الدعم",
    sub: "وكيل ذكي",
    subTeam: "فريقنا",
    greeting: "بماذا أساعدك؟",
    placeholder: "اكتب رسالتك…",
    again: "اكتب لمتابعة المحادثة…",
    input: "رسالتك",
    send: "إرسال",
    log: "المحادثة",
    team: "أحد أعضاء الفريق",
    waiting: "طلبنا انضمام أحد أعضاء فريقنا، وسيرد عليك هنا.",
    handoff: "تتحدث الآن مع فريقنا، وستظهر الردود هنا.",
    offline: "أنت غير متصل الآن. سنعيد الاتصال عند عودة الشبكة.",
    expired: "انتهت محادثتك السابقة. يمكنك بدء محادثة جديدة.",
    network: "انقطع الاتصال قبل وصول الرد.",
    rate: "أرسلت رسائل كثيرة. انتظر قليلًا ثم أعد المحاولة.",
    unavailable: "المحادثة غير متاحة الآن.",
    region: "المحادثة غير متاحة في منطقتك.",
    generic: "حدث خطأ.",
    retry: "إعادة المحاولة",
    tooLong: "الرسالة أطول من الحد المسموح.",
    sources: "المصادر",
    quick: "ردود سريعة",
    powered: "مدعوم من بَيْنُون",
    csatAsk: "انتهت المحادثة. هل حصلت على المساعدة التي تحتاجها؟",
    csatUp: "نعم، مفيدة",
    csatDown: "لم تكن مفيدة",
    csatThanks: "شكرًا لتقييمك.",
    voteAsk: "هل أفادك هذا الرد؟",
    voteUp: "مفيد",
    voteDown: "غير مفيد",
    voteThanks: "شكرًا لإخبارنا.",
    preTitle: "قبل أن نبدأ",
    preIntro: "شاركنا بياناتك ليتواصل معك فريقنا.",
    preOptional: " (اختياري)",
    pre_name: "الاسم",
    pre_email: "البريد الإلكتروني",
    pre_phone: "رقم الهاتف",
    pre_name_req: "اكتب اسمك.",
    pre_name_bad: "اكتب اسمك.",
    pre_email_req: "اكتب بريدك الإلكتروني.",
    pre_email_bad: "اكتب بريدًا إلكترونيًا صحيحًا، مثل name@example.com.",
    pre_phone_req: "اكتب رقم هاتفك.",
    pre_phone_bad: "اكتب رقم هاتف صحيحًا، مثل 0501234567 أو 0112345678.",
    preConsent: "نستخدم هذه البيانات للرد عليك فقط.",
    prePrivacy: "سياسة الخصوصية",
    preStart: "ابدأ المحادثة",
    human: "التحدث مع موظف",
    humanBusy: "جارٍ طلب موظف…",
    followUps: "ردود مقترحة",
    view: "عرض التفاصيل",
    call: "مكالمة صوتية",
    endCall: "إنهاء المكالمة",
    callStarting: "جارٍ الاتصال…",
    callListening: "أستمع إليك…",
    callThinking: "لحظة من فضلك…",
    callSpeaking: "الوكيل يتحدث…",
    micDenied: "اسمح باستخدام الميكروفون من إعدادات المتصفح لبدء المكالمة.",
    micUnavailable: "لم نجد ميكروفونًا يعمل على جهازك.",
    callFailed: "انقطعت المكالمة. حاول مرة أخرى.",
    callIdle: "أنهينا المكالمة لأننا لم نسمع صوتك.",
    callLimit: "انتهت المكالمة لبلوغها الحد الأقصى للمدة.",
    callDailyLimit: "استنفدت وقت المكالمات المتاح لك اليوم. حاول مرة أخرى غدًا.",
  },
  en: {
    open: "Open chat",
    unread: "New replies from our team",
    close: "Close chat",
    title: "Support",
    sub: "AI agent",
    subTeam: "Our team",
    greeting: "How can I help?",
    placeholder: "Write a message…",
    again: "Write to continue…",
    input: "Your message",
    send: "Send",
    log: "Conversation",
    team: "Team member",
    waiting: "We have asked a teammate to join. They will reply here.",
    handoff: "You are now talking to our team. Replies appear here.",
    offline: "You are offline. We will reconnect when you are back.",
    expired: "Your previous conversation ended. You can start a new one.",
    network: "The connection dropped before the reply arrived.",
    rate: "Too many messages. Wait a moment and try again.",
    unavailable: "Chat is unavailable right now.",
    region: "Chat is not available in your region.",
    generic: "Something went wrong.",
    retry: "Try again",
    tooLong: "This message is over the limit.",
    sources: "Sources",
    quick: "Quick replies",
    powered: "Powered by Baynun",
    csatAsk: "This conversation has ended. Did you get the help you needed?",
    csatUp: "Yes, helpful",
    csatDown: "Not helpful",
    csatThanks: "Thanks for your feedback.",
    voteAsk: "Was this helpful?",
    voteUp: "Helpful",
    voteDown: "Not helpful",
    voteThanks: "Thanks for telling us.",
    preTitle: "Before we start",
    preIntro: "Share your details so our team can follow up with you.",
    preOptional: " (optional)",
    pre_name: "Name",
    pre_email: "Email",
    pre_phone: "Phone",
    pre_name_req: "Enter your name.",
    pre_name_bad: "Enter your name.",
    pre_email_req: "Enter your email.",
    pre_email_bad: "Enter a valid email, like name@example.com.",
    pre_phone_req: "Enter your phone number.",
    pre_phone_bad:
      "Enter a valid phone number, like 0501234567 or +966501234567.",
    preConsent: "We use these details only to reply to you.",
    prePrivacy: "Privacy policy",
    preStart: "Start chat",
    human: "Ask for a person",
    humanBusy: "Asking a teammate…",
    followUps: "Suggested replies",
    view: "View details",
    call: "Voice call",
    endCall: "End call",
    callStarting: "Connecting…",
    callListening: "Listening…",
    callThinking: "One moment…",
    callSpeaking: "The agent is speaking…",
    micDenied:
      "Allow microphone access in your browser settings to start the call.",
    micUnavailable: "No working microphone was found on your device.",
    callFailed: "The call dropped. Please try again.",
    callIdle: "We ended the call because we could not hear you.",
    callLimit: "The call reached its time limit.",
    callDailyLimit:
      "You have used today's call time. Please try again tomorrow.",
  },
} satisfies Record<Lang, Record<string, string>>;

export type Strings = (typeof STRINGS)["en"];

/** "ar-EG" → "ar"; anything we do not ship copy for → null. */
export function toLang(value?: string | null): Lang | null {
  const base = value?.trim().toLowerCase().split(/[-_]/)[0];
  return base === "ar" || base === "en" ? base : null;
}

export interface LangSources {
  /** `data-lang` on the script tag, or `BaynunWidgetConfig.lang`. */
  configured?: string | null;
  /** `<html lang>` of the host page. */
  hostLang?: string | null;
  /** `navigator.languages`, most preferred first. */
  browser?: readonly string[];
}

/** Embed config, else host page language, else the first supported browser language, else Arabic. */
export function resolveLang(sources: LangSources): Lang {
  return (
    toLang(sources.configured) ??
    toLang(sources.hostLang) ??
    (sources.browser ?? []).map(toLang).find((lang) => lang !== null) ??
    "ar"
  );
}

export const dirOf = (lang: Lang): "rtl" | "ltr" =>
  lang === "ar" ? "rtl" : "ltr";
