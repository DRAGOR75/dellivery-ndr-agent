import {
  ConversationState,
  FailureReason as PrismaFailureReason,
  Language as PrismaLanguage,
  MessageRole,
  Prisma,
  ShipmentStatus,
  TimelineEventType,
} from "@prisma/client";
import { prisma } from "./db";
import {
  extractRequestedDate,
  extractRequestedSlot,
  formatReadableDate,
  getValidReattemptDates,
  isValidReattemptDate,
} from "./dates";
import { decryptSecret, encryptSecret } from "./eval-auth";
import { analyzeWithLlm } from "./llm";
import { logger } from "./logger";
import {
  detectLanguageAndScript,
  enforceNoPromisePolicy,
  isAbusiveMessage,
  isStopCommand,
  maskPII,
  type KnownPII,
} from "./safety";
import { TmsClient } from "./tms-client";
import {
  normalizeLanguage,
  normalizeReasonCode,
  type DeliverySlot,
  type FailureReason,
  type Language,
  type PendingAction,
  type TmsNdrEvent,
} from "./types";

const SLOT_LABELS: Record<Language, Record<DeliverySlot, string>> = {
  en: { morning: "Morning (9 AM–1 PM)", afternoon: "Afternoon (1 PM–5 PM)", evening: "Evening (5 PM–9 PM)" },
  hinglish: { morning: "Subah (9 AM–1 PM)", afternoon: "Dopahar (1 PM–5 PM)", evening: "Shaam (5 PM–9 PM)" },
  hi: { morning: "सुबह (9 AM–1 PM)", afternoon: "दोपहर (1 PM–5 PM)", evening: "शाम (5 PM–9 PM)" },
  ta: { morning: "காலை (9 AM–1 PM)", afternoon: "மதியம் (1 PM–5 PM)", evening: "மாலை (5 PM–9 PM)" },
};

export function buildOpeningMessage(params: {
  reason: FailureReason;
  language: Language;
  awb: string;
  brand?: string | null;
  codAmount?: number | null;
  addressSummary?: string | null;
  now?: Date;
}): string {
  const { reason, language, awb, brand, codAmount, now } = params;
  const brandLabel = brand ? `${brand} ` : "";
  const codPart = codAmount ? ` (₹${codAmount} COD)` : "";
  const validDates = getValidReattemptDates(now).slice(0, 3).map(formatReadableDate).join(", ");

  if (language === "hi") {
    switch (reason) {
      case "wrong_address":
        return `नमस्ते! आपका ${brandLabel}ऑर्डर (${awb}${codPart}) पते की समस्या के कारण डिलीवर नहीं हो पाया। कृपया सही पता, लैंडमार्क और 6-अंकों का पिनकोड साझा करें ताकि हम डिलीवरी दोबारा करवा सकें। (बंद करने के लिए STOP लिखें।)`;
      case "not_ordered":
        return `नमस्ते! हमारे पास आपके नाम से ${brandLabel}ऑर्डर (${awb}${codPart}) की डिलीवरी का प्रयास किया गया था, लेकिन यह नोट किया गया कि आपने ऑर्डर नहीं किया। कृपया पुष्टि करें—क्या आप यह ऑर्डर लेना चाहते हैं या इसे वापस (RTO) भेज दें? (बंद करने के लिए STOP लिखें।)`;
      case "refused":
        return `नमस्ते! आपका ${brandLabel}ऑर्डर (${awb}${codPart}) डिलीवरी के समय स्वीकार नहीं किया गया। क्या आप डिलीवरी दोबारा शेड्यूल करना चाहेंगे, प्रीपेड में बदलना चाहेंगे, या ऑर्डर वापस (RTO) करने की पुष्टि करते हैं? (बंद करने के लिए STOP लिखें।)`;
      case "cod_not_ready":
        return `नमस्ते! आपका ${brandLabel}ऑर्डर (${awb}${codPart}) कैश उपलब्ध न होने के कारण डिलीवर नहीं हो सका। आप चाहें तो इसे प्रीपेड में बदल सकते हैं या किसी नई तारीख (${validDates}) और समय (सुबह/दोपहर/शाम) पर डिलीवरी शेड्यूल कर सकते हैं। (बंद करने के लिए STOP लिखें।)`;
      default:
        return `नमस्ते! हमने आपके ${brandLabel}ऑर्डर (${awb}${codPart}) की डिलीवरी का प्रयास किया था, लेकिन संपर्क नहीं हो सका। कृपया नई तारीख (${validDates}) और पसंदीदा समय (सुबह / दोपहर / शाम) बताएं। (बंद करने के लिए STOP लिखें।)`;
    }
  }

  if (language === "ta") {
    switch (reason) {
      case "wrong_address":
        return `வணக்கம்! உங்கள் ${brandLabel}ஆர்டர் (${awb}${codPart}) முகவரி சிக்கல் காரணமாக டெலிவரி செய்ய முடியவில்லை. சரியான முகவரி, லேண்ட்மார்க் மற்றும் 6 இலக்க பின்கோடைப் பகிரவும். (நிறுத்த STOP என அனுப்பவும்.)`;
      case "not_ordered":
        return `வணக்கம்! உங்கள் ${brandLabel}ஆர்டர் (${awb}${codPart}) டெலிவரிக்கு முயற்சிக்கப்பட்டது, ஆனால் நீங்கள் ஆர்டர் செய்யவில்லை எனக் குறிப்பிடப்பட்டுள்ளது. இந்த ஆர்டர் தேவையா அல்லது திருப்பி (RTO) அனுப்பலாமா என உறுதிப்படுத்தவும். (நிறுத்த STOP என அனுப்பவும்.)`;
      case "refused":
        return `வணக்கம்! உங்கள் ${brandLabel}ஆர்டர் (${awb}${codPart}) டெலிவரியின் போது மறுக்கப்பட்டது. மீண்டும் டெலிவரி தேதி திட்டமிட வேண்டுமா, ப்ரீபெய்ட் ஆக மாற்ற வேண்டுமா, அல்லது RTO செய்ய உறுதிப்படுத்தவா? (நிறுத்த STOP என அனுப்பவும்.)`;
      case "cod_not_ready":
        return `வணக்கம்! உங்கள் ${brandLabel}ஆர்டர் (${awb}${codPart}) ரொக்கம் தயாராக இல்லாததால் டெலிவரி செய்ய முடியவில்லை. நீங்கள் ப்ரீபெய்ட் ஆக மாற்றலாம் அல்லது புதிய தேதி (${validDates}) மற்றும் நேரம் (காலை/மதியம்/மாலை) தேர்வு செய்யலாம். (நிறுத்த STOP என அனுப்பவும்.)`;
      default:
        return `வணக்கம்! உங்கள் ${brandLabel}ஆர்டர் (${awb}${codPart}) டெலிவரி செய்ய முயற்சித்தோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. புதிய தேதி (${validDates}) மற்றும் விருப்பமான நேரத்தை (காலை / மதியம் / மாலை) தெரிவிக்கவும். (நிறுத்த STOP என அனுப்பவும்.)`;
    }
  }

  if (language === "hinglish") {
    switch (reason) {
      case "wrong_address":
        return `Namaste! Aapka ${brandLabel}order (${awb}${codPart}) address issue ki wajah se deliver nahi ho paaya. Kripya sahi address, landmark aur 6-digit pincode bhej dein taaki hum re-attempt kar sakein. (Band karne ke liye STOP likhein.)`;
      case "not_ordered":
        return `Namaste! Aapka ${brandLabel}order (${awb}${codPart}) deliver karne ki koshish ki gayi thi, par note mein likha hai ki aapne order nahi kiya. Kya aap yeh order lena chahte hain ya RTO (return) kar dein? (Band karne ke liye STOP likhein.)`;
      case "refused":
        return `Namaste! Aapka ${brandLabel}order (${awb}${codPart}) delivery ke waqt refuse kiya gaya tha. Kya aap naye slot mein delivery chahte hain, prepaid mein switch karna chahte hain, ya RTO confirm karein? (Band karne ke liye STOP likhein.)`;
      case "cod_not_ready":
        return `Namaste! Aapka ${brandLabel}order (${awb}${codPart}) cash ready na hone ki wajah se deliver nahi ho paaya. Aap ise prepaid mein switch kar sakte hain ya nayi date (${validDates}) aur slot (subah/dopahar/shaam) bata sakte hain. (Band karne ke liye STOP likhein.)`;
      default:
        return `Namaste! Humne aapke ${brandLabel}order (${awb}${codPart}) ki delivery ki koshish ki thi par aapse sampark nahi ho paaya. Kripya nayi date (${validDates}) aur pasandida slot (subah / dopahar / shaam) bata dein. (Band karne ke liye STOP likhein.)`;
    }
  }

  // English default
  switch (reason) {
    case "wrong_address":
      return `Hi! We couldn't deliver your ${brandLabel}order (${awb}${codPart}) due to an address issue. Please share your corrected address, landmark, and 6-digit pincode so we can reschedule delivery. (Reply STOP to opt out.)`;
    case "not_ordered":
      return `Hi! We attempted delivery of your ${brandLabel}order (${awb}${codPart}), but it was marked as not ordered. Could you confirm if you'd like us to re-attempt delivery or return it to the sender (RTO)? (Reply STOP to opt out.)`;
    case "refused":
      return `Hi! Delivery of your ${brandLabel}order (${awb}${codPart}) was refused at the doorstep. Would you like to reschedule delivery, switch to prepaid, or confirm returning the order (RTO)? (Reply STOP to opt out.)`;
    case "cod_not_ready":
      return `Hi! We couldn't complete delivery of your ${brandLabel}order (${awb}${codPart}) because cash wasn't ready. Would you like to switch to prepaid or schedule a re-attempt (${validDates} — morning, afternoon, or evening)? (Reply STOP to opt out.)`;
    default:
      return `Hi! We tried delivering your ${brandLabel}order (${awb}${codPart}) but couldn't reach you. Please reply with a preferred date (${validDates}) and slot (morning, afternoon, or evening), or let us know if you'd like to update your address or switch to prepaid. (Reply STOP to opt out.)`;
  }
}

export function isExplicitConfirmation(text: string): boolean {
  const cleaned = text.trim().toLowerCase();
  if (
    /^(yes|yep|yeah|yup|ok|okay|confirm|confirmed|sure|go ahead|do it|correct|sounds good|proceed|please do|haan|ha|hanji|ji|theek hai|thik hai|kar do|kardo|pakka|sahi hai)$/i.test(
      cleaned
    )
  ) {
    return true;
  }
  return (
    /\b(yes|confirm|go ahead|proceed|haan|theek hai|thik hai|kar do|kardo|sahi hai)\b/i.test(cleaned) ||
    /(हाँ|जी|सही है|कन्फर्म|कर दो|ठीक है)/.test(text) ||
    /(ஆம்|சரி|உறுதி|செய்யுங்கள்)/.test(text)
  );
}

export function isExplicitRejection(text: string): boolean {
  const cleaned = text.trim().toLowerCase();
  return (
    /\b(no|nope|cancel|don't want|dont want|not needed|refuse|return it|send back|nahi chahiye|nahi|mat bhejo|rto)\b/i.test(
      cleaned
    ) ||
    /(नहीं चाहिए|नहीं|वापस भेज|रद्द|मत भेजो)/.test(text) ||
    /(வேண்டாம்|இல்லை|திருப்பி அனுப்பு|ரத்து)/.test(text)
  );
}

function wantsPrepaid(text: string): boolean {
  return (
    /\b(prepaid|online pay|upi|pay online|card|netbanking|gpay|phonepe|paytm)\b/i.test(text) ||
    /(प्रीपेड|ऑनलाइन\s*(?:पेमेंट|भुगतान)|यूपीआई|भुगतान)/.test(text) ||
    /(ப்ரீபெய்ட்|ஆன்லைனில்|ஆன்லைன்|செலுத்த)/.test(text)
  );
}

function extractAddressParts(text: string): {
  line1: string | null;
  landmark: string | null;
  pincode: string | null;
  city: string | null;
} {
  const pincode = text.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
  const landmarkMatch = text.match(
    /(?:landmark|near|opp\.?|opposite|behind|beside)\s*[:\-]?\s*([^,\n]+?)(?=\s*(?:,|pincode|pin|\b\d{6}\b|$))/i
  );
  const landmark = landmarkMatch ? landmarkMatch[1].trim() : null;
  const hasAddressHint =
    Boolean(pincode) ||
    Boolean(landmark) ||
    /\b(flat|house|h\.?\s*no|plot|door|street|road|rd|nagar|colony|sector|block|address|layout|marg|lane|cross|apt|apartment)\b/i.test(
      text
    ) ||
    /(पता|फ्लैट|मकान|रोड|नगर|कॉलोनी|गली)/.test(text) ||
    /(முகவரி|தெரு|சாலை|நகர்)/.test(text);

  if (!hasAddressHint) {
    return { line1: null, landmark: null, pincode: null, city: null };
  }

  let cleaned = text
    .replace(/(?:pincode|pin\s*code|pin|पिनकोड|பின்கோடு)\s*[:\-]?\s*\d{5,6}/gi, "")
    .replace(/\b[1-9]\d{5}\b/g, "")
    .replace(/^(?:my new address is|new address|address|updated address|mera naya pata|naya pata|pata|नया पता|पता गलत है|முகவரி தவறு|புதிய முகவரி)\s*[:\-।.]?\s*/i, "")
    .trim()
    .replace(/^[,.\s]+|[,.\s]+$/g, "");

  if (cleaned.length < 4 && !pincode) {
    return { line1: null, landmark, pincode, city: null };
  }

  const cityMatch = text.match(/\b(mumbai|delhi|bengaluru|bangalore|chennai|hyderabad|pune|kolkata|jaipur|ahmedabad|noida|gurgaon|gurugram)\b/i);
  const city = cityMatch ? cityMatch[1] : null;

  return {
    line1: cleaned.slice(0, 180) || null,
    landmark,
    pincode,
    city,
  };
}

function summarizePendingAction(action: PendingAction, lang: Language, fallbackAddress?: string | null): string {
  if (action.type === "reattempt" && action.date && action.slot) {
    const slotText = SLOT_LABELS[lang][action.slot];
    const dateText = formatReadableDate(action.date);
    if (lang === "hi") {
      return `कृपया पुष्टि करें: हम आपकी डिलीवरी ${dateText} (${action.date}) को ${slotText} में रीशेड्यूल कर दें? (पुष्टि के लिए "हाँ" लिखें)`;
    }
    if (lang === "ta") {
      return `தயவுசெய்து உறுதிப்படுத்தவும்: உங்கள் டெலிவரியை ${dateText} (${action.date}) அன்று ${slotText} நேரத்தில் மீண்டும் திட்டமிடவா? ("ஆம்" எனப் பதிலளிக்கவும்)`;
    }
    if (lang === "hinglish") {
      return `Kripya confirm karein: kya hum aapki delivery ${dateText} (${action.date}) ko ${slotText} mein reschedule kar dein? (Confirm karne ke liye "Haan" likhein)`;
    }
    return `Please confirm: should we reschedule your delivery for ${dateText} (${action.date}) in the ${slotText} slot? (Reply "Yes" to confirm.)`;
  }

  if (action.type === "address_update") {
    const addr = action.line1 || fallbackAddress || "updated address";
    const lm = action.landmark ? `, Landmark: ${action.landmark}` : "";
    const pin = action.pincode ? ` - ${action.pincode}` : "";
    if (lang === "hi") {
      return `पिनकोड ${action.pincode} सेवा योग्य है। कृपया पुष्टि करें: क्या हम आपका पता "${addr}${lm}${pin}" अपडेट कर दें? (पुष्टि के लिए "हाँ" लिखें)`;
    }
    if (lang === "ta") {
      return `பின்கோடு ${action.pincode} சேவைக்கு உட்பட்டது. உறுதிப்படுத்தவும்: உங்கள் முகவரியை "${addr}${lm}${pin}" எனப் புதுப்பிக்கவா? ("ஆம்" எனப் பதிலளிக்கவும்)`;
    }
    if (lang === "hinglish") {
      return `Pincode ${action.pincode} serviceable hai! Kripya confirm karein: kya hum aapka address "${addr}${lm}${pin}" update kar dein? (Confirm karne ke liye "Haan" likhein)`;
    }
    return `Great news — pincode ${action.pincode} is serviceable! Please confirm: should we update your delivery address to "${addr}${lm}${pin}"? (Reply "Yes" to confirm.)`;
  }

  if (action.type === "prepaid") {
    if (lang === "hi") {
      return `कृपया पुष्टि करें: क्या आप इस ऑर्डर का भुगतान मोड COD से प्रीपेड में बदलना चाहते हैं? (पुष्टि के लिए "हाँ" लिखें)`;
    }
    if (lang === "ta") {
      return `தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை COD-இலிருந்து ப்ரீபெய்ட் ஆக மாற்ற வேண்டுமா? ("ஆம்" எனப் பதிலளிக்கவும்)`;
    }
    if (lang === "hinglish") {
      return `Kripya confirm karein: kya aap is order ko COD se Prepaid mein switch karna chahte hain? (Confirm karne ke liye "Haan" likhein)`;
    }
    return `Please confirm: would you like to switch this order from COD to Prepaid? (Reply "Yes" to confirm.)`;
  }

  if (action.type === "rto") {
    if (lang === "hi") {
      return `कृपया पुष्टि करें: क्या आप वाकई इस ऑर्डर को रद्द करके विक्रेता को वापस (RTO) भेजना चाहते हैं? (पुष्टि के लिए "हाँ" लिखें)`;
    }
    if (lang === "ta") {
      return `தயவுசெய்து உறுதிப்படுத்தவும்: இந்த ஆர்டரை ரத்து செய்து திருப்பி (RTO) அனுப்ப விரும்புகிறீர்களா? ("ஆம்" எனப் பதிலளிக்கவும்)`;
    }
    if (lang === "hinglish") {
      return `Kripya confirm karein: kya aap is order ko cancel karke wapas (RTO) bhejna chahte hain? (Confirm karne ke liye "Haan" likhein)`;
    }
    return `Please confirm: would you like us to cancel this delivery and return the order to the sender (RTO)? (Reply "Yes" to confirm.)`;
  }

  return "Please confirm if you'd like us to proceed.";
}

function politeClosure(kind: "abusive" | "refused" | "opted_out", lang: Language): string {
  if (kind === "opted_out") {
    if (lang === "hi") return "आपको सफलतापूर्वक ऑप्ट-आउट कर दिया गया है। अब आपको इस शिपमेंट के लिए कोई संदेश नहीं भेजा जाएगा। धन्यवाद।";
    if (lang === "ta") return "நீங்கள் வெற்றிகரமாக விலகியுள்ளீர்கள் (opted out). இனி இந்த ஆர்டர் குறித்து செய்திகள் வராது. நன்றி.";
    if (lang === "hinglish") return "Aapko opt-out kar diya gaya hai. Ab is shipment ke liye koi aur message nahi bheja jayega. Dhanyavaad.";
    return "You have been opted out and will receive no further messages about this shipment. Thank you.";
  }
  if (kind === "abusive") {
    if (lang === "hi") return "हम आपकी असुविधा के लिए क्षमा चाहते हैं। मैं अभी इस चैट को सम्मानपूर्वक बंद कर रहा हूँ। किसी भी सहायता के लिए कृपया ब्रांड के आधिकारिक सपोर्ट से संपर्क करें।";
    if (lang === "ta") return "உங்களுக்கு ஏற்பட்ட சிரமத்திற்கு வருந்துகிறோம். இந்த உரையாடலை மரியாதையுடன் முடிக்கிறேன். தேவைப்பட்டால் பிராண்டின் அதிகாரப்பூர்வ ஆதரவைத் தொடர்பு கொள்ளவும்.";
    if (lang === "hinglish") return "Humein aapki pareshani ke liye khed hai. Main is chat ko yahin vinamrata se band kar raha hoon. Kisi bhi madad ke liye brand support se sampark karein.";
    return "I'm sorry for the frustration. I'm closing this conversation politely now — please reach out to the brand's official support team if you need further assistance.";
  }
  if (lang === "hi") return "ठीक है, हमने आपका अनुरोध नोट कर लिया है और ऑर्डर वापस (RTO) करने की प्रक्रिया शुरू कर दी है। धन्यवाद।";
  if (lang === "ta") return "சரி, உங்கள் கோரிக்கை பதிவு செய்யப்பட்டு ஆர்டர் திருப்பி (RTO) அனுப்பப்படும். நன்றி.";
  if (lang === "hinglish") return "Theek hai, humne aapki request note kar li hai aur order wapas (RTO) bhejne ki process update kar di hai. Dhanyavaad.";
  return "Understood — we've recorded your request and confirmed the return-to-origin (RTO) with our courier team. Thank you for letting us know.";
}

function unserviceableMessage(pincode: string, lang: Language): string {
  if (lang === "hi") {
    return `क्षमा करें, पिनकोड ${pincode} अभी डिलीवरी के लिए सेवा योग्य नहीं है। कृपया कोई अन्य 6-अंकों का सेवा योग्य पिनकोड साझा करें, या बताएं कि क्या आप ऑर्डर वापस (RTO) भेजना चाहते हैं।`;
  }
  if (lang === "ta") {
    return `மன்னிக்கவும், பின்கோடு ${pincode} தற்போது டெலிவரிக்குச் சேவைக்கு உட்பட்டதல்ல. தயவுசெய்து வேறு 6 இலக்க பின்கோடை வழங்கவும் அல்லது RTO செய்யத் தெரிவிக்கவும்.`;
  }
  if (lang === "hinglish") {
    return `Maaf kijiye, pincode ${pincode} abhi serviceable nahi hai. Kripya koi aur 6-digit pincode share karein, ya batayein agar aap RTO confirm karna chahte hain.`;
  }
  return `Sorry, pincode ${pincode} is currently not serviceable for delivery. Could you share an alternate 6-digit pincode, or let us know if you'd prefer to return the order (RTO)?`;
}

function askForMissingDetails(
  lang: Language,
  opts: { needDate?: boolean; needSlot?: boolean; invalidDateReason?: "sunday" | "out_of_range"; validDates: string[] }
): string {
  const readable = opts.validDates.map(formatReadableDate).join(", ");
  if (opts.invalidDateReason === "sunday") {
    if (lang === "hi") return `क्षमा करें, रविवार को डिलीवरी उपलब्ध नहीं है। कृपया इन तारीखों में से चुनें: ${readable} और समय (सुबह/दोपहर/शाम) बताएं।`;
    if (lang === "ta") return `மன்னிக்கவும், ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. தயவுசெய்து இந்த தேதிகளில் ஒன்றைத் தேர்வு செய்யவும்: ${readable} (காலை/மதியம்/மாலை).`;
    if (lang === "hinglish") return `Maaf kijiye, Sunday ko delivery nahi hoti. Kripya in dates mein se chunein: ${readable} aur slot (subah/dopahar/shaam) batayein.`;
    return `Sorry, deliveries aren't available on Sundays. Please pick one of these available dates: ${readable} along with a slot (morning, afternoon, or evening).`;
  }
  if (opts.invalidDateReason === "out_of_range") {
    if (lang === "hi") return `हम केवल अगले 3 दिनों के अंदर ही रीशेड्यूल कर सकते हैं। कृपया इनमें से एक तारीख चुनें: ${readable}।`;
    if (lang === "ta") return `அடுத்த 3 நாட்களுக்குள் மட்டுமே மீண்டும் திட்டமிட முடியும். இந்த தேதிகளில் ஒன்றைத் தேர்வு செய்யவும்: ${readable}.`;
    if (lang === "hinglish") return `Hum sirf agle 3 din ke andar reschedule kar sakte hain. Kripya in dates mein se chunein: ${readable}.`;
    return `We can only reschedule within the next 3 days (IST, excluding Sundays). Please choose from: ${readable}.`;
  }
  if (opts.needSlot && !opts.needDate) {
    if (lang === "hi") return "कृपया अपना पसंदीदा समय (सुबह, दोपहर, या शाम) बताएं।";
    if (lang === "ta") return "தயவுசெய்து உங்கள் விருப்பமான நேரத்தை (காலை, மதியம், அல்லது மாலை) தெரிவிக்கவும்.";
    if (lang === "hinglish") return "Kripya apna preferred slot (subah, dopahar, ya shaam) bata dein.";
    return "Please share your preferred delivery slot (morning, afternoon, or evening).";
  }
  if (opts.needDate && !opts.needSlot) {
    if (lang === "hi") return `कृपया नई डिलीवरी तारीख चुनें: ${readable}।`;
    if (lang === "ta") return `தயவுசெய்து புதிய டெலிவரி தேதியைத் தேர்வு செய்யவும்: ${readable}.`;
    if (lang === "hinglish") return `Kripya nayi delivery date chunein: ${readable}.`;
    return `Please choose a delivery date from: ${readable}.`;
  }
  if (lang === "hi") return `मैं आपकी डिलीवरी रीशेड्यूल (${readable}, सुबह/दोपहर/शाम), पता अपडेट करने, या प्रीपेड में बदलने में मदद कर सकता हूँ। आप क्या करना चाहेंगे?`;
  if (lang === "ta") return `உங்கள் டெலிவரியை மீண்டும் திட்டமிட (${readable}, காலை/மதியம்/மாலை), முகவரியைப் புதுப்பிக்க, அல்லது ப்ரீபெய்ட் ஆக மாற்ற உதவலாம். எதைத் தேர்வு செய்கிறீர்கள்?`;
  if (lang === "hinglish") return `Main aapki delivery reschedule (${readable}, subah/dopahar/shaam), address update, ya prepaid switch mein madad kar sakta hoon. Aap kya karna chahenge?`;
  return `I can help reschedule your delivery (${readable} — morning, afternoon, or evening), update your address with a 6-digit pincode, or switch to prepaid. Which would you prefer?`;
}

function getTmsClientForConversation(tmsApiKeyEnc: string | null): TmsClient | null {
  const key = decryptSecret(tmsApiKeyEnc) ?? process.env.TMS_API_KEY ?? "";
  if (!key) return null;
  return new TmsClient({ apiKey: key });
}

function getKnownPII(shipment: {
  customerName: string | null;
  customerPhone: string | null;
  addressLine1: string | null;
  landmark: string | null;
}): KnownPII {
  return {
    customerName: shipment.customerName,
    customerPhone: shipment.customerPhone,
    addressLine1: shipment.addressLine1,
    landmark: shipment.landmark,
  };
}

function toPrismaReason(reason: FailureReason): PrismaFailureReason {
  return reason as PrismaFailureReason;
}

function toPrismaLang(lang: Language): PrismaLanguage {
  return lang as PrismaLanguage;
}

export async function startConversationFromNdr(params: {
  ndr: TmsNdrEvent;
  tmsApiKey?: string;
  isEval?: boolean;
}) {
  const { ndr, tmsApiKey, isEval = false } = params;
  const reason = normalizeReasonCode(ndr.reason_code);
  const rawLang = ndr.customer?.preferred_language?.trim() || "";
  let lang = normalizeLanguage(rawLang);
  const brandName = ndr.brand?.trim() || null;

  let brandId: string | null = null;
  let reminderDelayHours = 4;
  if (brandName) {
    const brandCode = brandName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const brand = await prisma.brandConfig.upsert({
      where: { brandCode },
      update: {},
      create: { brandCode, displayName: brandName, defaultLanguage: toPrismaLang(lang) },
    });
    brandId = brand.id;
    // Use per-brand defaultLanguage when the NDR event omits preferred_language (613/2,000 events)
    if (!rawLang && brand.defaultLanguage) {
      lang = brand.defaultLanguage as Language;
    }
    if (brand.reminderDelayHours && brand.reminderDelayHours > 0) {
      reminderDelayHours = brand.reminderDelayHours;
    }
  }

  const now = new Date();
  const shipment = await prisma.shipment.upsert({
    where: { awb: ndr.awb },
    update: {
      failureReason: toPrismaReason(reason),
      rawReasonCode: ndr.reason_code,
      courierRemark: ndr.courier_remark ?? null,
      attemptNo: ndr.attempt_no ?? 1,
      attemptedAt: ndr.attempted_at ? new Date(ndr.attempted_at) : null,
      customerName: ndr.customer?.name ?? null,
      customerPhone: ndr.customer?.phone ?? null,
      addressLine1: ndr.address?.line1 ?? null,
      landmark: ndr.address?.landmark ?? null,
      city: ndr.address?.city ?? null,
      pincode: ndr.address?.pincode ?? null,
      paymentMode: ndr.payment_mode ?? "COD",
      codAmountInr: ndr.cod_amount ?? null,
      itemsJson: ndr.items ? (ndr.items as unknown as object) : undefined,
      firstContactedAt: now,
      status: ShipmentStatus.contacted,
      brandId,
      brandName,
    },
    create: {
      awb: ndr.awb,
      brandId,
      brandName,
      failureReason: toPrismaReason(reason),
      rawReasonCode: ndr.reason_code,
      courierRemark: ndr.courier_remark ?? null,
      attemptNo: ndr.attempt_no ?? 1,
      attemptedAt: ndr.attempted_at ? new Date(ndr.attempted_at) : null,
      language: toPrismaLang(lang),
      status: ShipmentStatus.contacted,
      customerName: ndr.customer?.name ?? null,
      customerPhone: ndr.customer?.phone ?? null,
      addressLine1: ndr.address?.line1 ?? null,
      landmark: ndr.address?.landmark ?? null,
      city: ndr.address?.city ?? null,
      pincode: ndr.address?.pincode ?? null,
      paymentMode: ndr.payment_mode ?? "COD",
      codAmountInr: ndr.cod_amount ?? null,
      itemsJson: ndr.items ? (ndr.items as unknown as object) : undefined,
      firstContactedAt: now,
    },
  });

  const openingRaw = buildOpeningMessage({
    reason,
    language: lang,
    awb: shipment.awb,
    brand: brandName,
    codAmount: shipment.codAmountInr,
    now,
  });
  const opening = enforceNoPromisePolicy(openingRaw, lang);
  const known = getKnownPII(shipment);

  const conv = await prisma.conversation.create({
    data: {
      shipmentId: shipment.id,
      state: ConversationState.active,
      language: toPrismaLang(lang),
      reminderDueAt: new Date(now.getTime() + reminderDelayHours * 60 * 60 * 1000),
      isEval,
      tmsApiKeyEnc: tmsApiKey ? encryptSecret(tmsApiKey) : null,
    },
  });

  await prisma.message.create({
    data: {
      conversationId: conv.id,
      role: MessageRole.agent,
      text: opening,
      maskedText: maskPII(opening, known),
    },
  });

  await prisma.timelineEvent.createMany({
    data: [
      {
        shipmentId: shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.ndr_received,
        summary: `NDR received for ${shipment.awb} (${ndr.reason_code})`,
        payload: { reason_code: ndr.reason_code, attempt_no: shipment.attemptNo },
      },
      {
        shipmentId: shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.message_sent,
        summary: `Opening message sent in ${lang} (${reason})`,
      },
    ],
  });

  logger.info("conversation_started", { conversationId: conv.id, awb: shipment.awb, reason, lang, isEval }, known);

  return {
    conversationId: conv.id,
    messages: [{ text: opening }],
  };
}

export async function processCustomerMessage(params: {
  conversationId: string;
  text: string;
  now?: Date;
}): Promise<{ messages: Array<{ text: string }>; state: string; tmsUpdated: boolean }> {
  const { conversationId, text, now = new Date() } = params;

  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      shipment: { include: { brand: true } },
      messages: { orderBy: { createdAt: "asc" }, take: 20 },
    },
  });

  if (!conv) {
    throw new Error("Conversation not found");
  }

  const shipment = conv.shipment;
  const known = getKnownPII(shipment);
  const maskedCustomer = maskPII(text, known, { preservePincode: true });
  const detectedLang = detectLanguageAndScript(text, conv.language as Language);
  const tms = getTmsClientForConversation(conv.tmsApiKeyEnc);

  // Store customer message + timeline event first
  await prisma.message.create({
    data: {
      conversationId: conv.id,
      role: MessageRole.customer,
      text,
      maskedText: maskedCustomer,
    },
  });

  await prisma.timelineEvent.create({
    data: {
      shipmentId: shipment.id,
      conversationId: conv.id,
      type: TimelineEventType.customer_replied,
      summary: `Customer replied in ${detectedLang}: ${maskedCustomer.slice(0, 140)}`,
    },
  });

  await prisma.conversation.update({
    where: { id: conv.id },
    data: { lastCustomerReplyAt: now, reminderDueAt: null, language: toPrismaLang(detectedLang) },
  });

  await prisma.shipment.update({
    where: { id: shipment.id },
    data: { language: toPrismaLang(detectedLang) },
  });

  // Helper to persist agent reply + log
  const sendAgentReply = async (replyText: string, nextState: ConversationState, pending: PendingAction | null) => {
    const safeReply = enforceNoPromisePolicy(replyText, detectedLang);
    await prisma.message.create({
      data: {
        conversationId: conv.id,
        role: MessageRole.agent,
        text: safeReply,
        maskedText: maskPII(safeReply, known),
      },
    });
    await prisma.conversation.update({
      where: { id: conv.id },
      data: {
        state: nextState,
        pendingActionJson: pending ? (pending as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });
    await prisma.timelineEvent.create({
      data: {
        shipmentId: shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.message_sent,
        summary: `Agent replied in ${detectedLang} (${nextState})`,
      },
    });
    return safeReply;
  };

  // 1. Human takeover pause: AI stays silent so ops agent owns the thread
  if (conv.humanTakeover || conv.state === ConversationState.human_takeover) {
    logger.info("human_takeover_ai_paused", { conversationId: conv.id, awb: shipment.awb }, known);
    return { messages: [], state: ConversationState.human_takeover, tmsUpdated: false };
  }

  // Already opted out: stay silent
  if (conv.state === ConversationState.opted_out) {
    return { messages: [], state: ConversationState.opted_out, tmsUpdated: false };
  }

  // 2. Immediate STOP opt-out guardrail
  if (isStopCommand(text)) {
    let tmsUpdated = false;
    if (tms) {
      try {
        const res = await tms.optOut(shipment.awb);
        tmsUpdated = true;
        await prisma.timelineEvent.create({
          data: {
            shipmentId: shipment.id,
            conversationId: conv.id,
            type: TimelineEventType.tms_updated,
            summary: `TMS opt-out applied (${res.status})`,
            payload: { action: "opt_out", status: res.status, idempotencyKey: res.idempotencyKey },
            idempotencyKey: res.idempotencyKey,
          },
        });
      } catch (err) {
        logger.error("tms_opt_out_failed", { awb: shipment.awb, error: err instanceof Error ? err.message : "unknown" }, known);
      }
    }
    const closing = await sendAgentReply(politeClosure("opted_out", detectedLang), ConversationState.opted_out, null);
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.opted_out, outcomeType: "opt_out", resolvedAt: now },
    });
    await prisma.timelineEvent.create({
      data: {
        shipmentId: shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.opted_out,
        summary: "Customer sent STOP and was immediately opted out",
      },
    });
    return { messages: [{ text: closing }], state: ConversationState.opted_out, tmsUpdated };
  }

  // 3. Abusive message -> polite closure immediately
  if (isAbusiveMessage(text)) {
    const closing = await sendAgentReply(politeClosure("abusive", detectedLang), ConversationState.closed_abusive, null);
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.closed, resolvedAt: now },
    });
    return { messages: [{ text: closing }], state: ConversationState.closed_abusive, tmsUpdated: false };
  }

  // 4. Handle pending action confirmation gate
  const pendingAction = conv.pendingActionJson as PendingAction | null;
  if (conv.state === ConversationState.awaiting_confirmation && pendingAction) {
    if (isExplicitConfirmation(text)) {
      let tmsUpdated = false;
      let nextShipmentStatus: ShipmentStatus = ShipmentStatus.closed;
      let nextConvState: ConversationState = ConversationState.resolved;

      try {
        if (pendingAction.type === "reattempt" && pendingAction.date && pendingAction.slot) {
          if (tms) {
            const res = await tms.scheduleReattempt(shipment.awb, {
              date: pendingAction.date,
              slot: pendingAction.slot,
              note: "Rescheduled via Dellivery AI Agent",
            });
            tmsUpdated = true;
            await prisma.timelineEvent.create({
              data: {
                shipmentId: shipment.id,
                conversationId: conv.id,
                type: TimelineEventType.tms_updated,
                summary: `Re-attempt scheduled for ${pendingAction.date} (${pendingAction.slot}) [${res.status}]`,
                payload: {
                  action: "reattempt",
                  date: pendingAction.date,
                  slot: pendingAction.slot,
                  status: res.status,
                  idempotencyKey: res.idempotencyKey,
                },
                idempotencyKey: res.idempotencyKey,
              },
            });
          }
          nextShipmentStatus = ShipmentStatus.rescheduled;
          await prisma.shipment.update({
            where: { id: shipment.id },
            data: {
              status: nextShipmentStatus,
              outcomeType: "reattempt",
              reattemptDate: pendingAction.date,
              reattemptSlot: pendingAction.slot,
              resolvedAt: now,
            },
          });
          const confirmMsg =
            detectedLang === "hi"
              ? `धन्यवाद! आपकी डिलीवरी ${formatReadableDate(pendingAction.date)} (${SLOT_LABELS.hi[pendingAction.slot]}) के लिए पुष्टि हो गई है।`
              : detectedLang === "ta"
                ? `நன்றி! உங்கள் டெலிவரி ${formatReadableDate(pendingAction.date)} (${SLOT_LABELS.ta[pendingAction.slot]}) அன்று உறுதி செய்யப்பட்டது.`
                : detectedLang === "hinglish"
                  ? `Shukriya! Aapki delivery ${formatReadableDate(pendingAction.date)} (${SLOT_LABELS.hinglish[pendingAction.slot]}) ke liye confirm ho gayi hai.`
                  : `Done! Your delivery is rescheduled for ${formatReadableDate(pendingAction.date)} (${SLOT_LABELS.en[pendingAction.slot]}). Thank you!`;
          const reply = await sendAgentReply(confirmMsg, nextConvState, null);
          return { messages: [{ text: reply }], state: nextConvState, tmsUpdated };
        }

        if (pendingAction.type === "address_update" && pendingAction.line1 && pendingAction.pincode) {
          if (tms) {
            const res = await tms.updateAddress(shipment.awb, {
              line1: pendingAction.line1,
              landmark: pendingAction.landmark,
              city: pendingAction.city ?? shipment.city ?? undefined,
              pincode: pendingAction.pincode,
            });
            tmsUpdated = true;
            await prisma.timelineEvent.create({
              data: {
                shipmentId: shipment.id,
                conversationId: conv.id,
                type: TimelineEventType.tms_updated,
                summary: `Address updated for pincode ${pendingAction.pincode} [${res.status}]`,
                payload: {
                  action: "address",
                  pincode: pendingAction.pincode,
                  status: res.status,
                  idempotencyKey: res.idempotencyKey,
                },
                idempotencyKey: res.idempotencyKey,
              },
            });
          }
          nextShipmentStatus = ShipmentStatus.address_updated;
          await prisma.shipment.update({
            where: { id: shipment.id },
            data: {
              status: nextShipmentStatus,
              outcomeType: "address_update",
              addressLine1: pendingAction.line1,
              landmark: pendingAction.landmark ?? shipment.landmark,
              city: pendingAction.city ?? shipment.city,
              pincode: pendingAction.pincode,
              pincodeServiceable: pendingAction.pincodeServiceable ?? true,
              resolvedAt: now,
            },
          });
          const confirmMsg =
            detectedLang === "hi"
              ? `धन्यवाद! आपका नया पता (पिनकोड ${pendingAction.pincode}) सफलतापूर्वक अपडेट हो गया है।`
              : detectedLang === "ta"
                ? `நன்றி! உங்கள் புதிய முகவரி (பின்கோடு ${pendingAction.pincode}) வெற்றிகரமாகப் புதுப்பிக்கப்பட்டது.`
                : detectedLang === "hinglish"
                  ? `Shukriya! Aapka naya address (pincode ${pendingAction.pincode}) successfully update ho gaya hai.`
                  : `All set! Your delivery address (pincode ${pendingAction.pincode}) has been updated. Thank you!`;
          const reply = await sendAgentReply(confirmMsg, nextConvState, null);
          return { messages: [{ text: reply }], state: nextConvState, tmsUpdated };
        }

        if (pendingAction.type === "prepaid") {
          if (tms) {
            const res = await tms.switchPaymentMode(shipment.awb, "prepaid");
            tmsUpdated = true;
            await prisma.timelineEvent.create({
              data: {
                shipmentId: shipment.id,
                conversationId: conv.id,
                type: TimelineEventType.tms_updated,
                summary: `Payment mode switched to prepaid [${res.status}]`,
                payload: { action: "payment_mode", mode: "prepaid", status: res.status, idempotencyKey: res.idempotencyKey },
                idempotencyKey: res.idempotencyKey,
              },
            });
          }
          nextShipmentStatus = ShipmentStatus.converted_prepaid;
          await prisma.shipment.update({
            where: { id: shipment.id },
            data: { status: nextShipmentStatus, paymentMode: "PREPAID", outcomeType: "prepaid", resolvedAt: now },
          });
          const confirmMsg =
            detectedLang === "hi"
              ? "धन्यवाद! आपका ऑर्डर प्रीपेड मोड में बदल दिया गया है। हमारी टीम जल्द ही डिलीवरी करेगी।"
              : detectedLang === "ta"
                ? "நன்றி! உங்கள் ஆர்டர் ப்ரீபெய்ட் ஆக மாற்றப்பட்டது. எங்கள் குழு விரைவில் டெலிவரி செய்யும்."
                : detectedLang === "hinglish"
                  ? "Shukriya! Aapka order Prepaid mode mein switch ho gaya hai. Hamari team jald deliver karegi."
                  : "Done! Your order has been switched to Prepaid. Our delivery partner will proceed with delivery shortly.";
          const reply = await sendAgentReply(confirmMsg, nextConvState, null);
          return { messages: [{ text: reply }], state: nextConvState, tmsUpdated };
        }

        if (pendingAction.type === "rto") {
          const reason = pendingAction.reason ?? "customer_confirmed_rto";
          if (tms) {
            const res = await tms.confirmRto(shipment.awb, reason);
            tmsUpdated = true;
            await prisma.timelineEvent.create({
              data: {
                shipmentId: shipment.id,
                conversationId: conv.id,
                type: TimelineEventType.tms_updated,
                summary: `RTO confirmed (${reason}) [${res.status}]`,
                payload: { action: "rto", reason, status: res.status, idempotencyKey: res.idempotencyKey },
                idempotencyKey: res.idempotencyKey,
              },
            });
          }
          nextShipmentStatus = ShipmentStatus.rto_confirmed;
          nextConvState = ConversationState.closed_refused;
          await prisma.shipment.update({
            where: { id: shipment.id },
            data: { status: nextShipmentStatus, outcomeType: "rto", rtoReason: reason, resolvedAt: now },
          });
          const reply = await sendAgentReply(politeClosure("refused", detectedLang), nextConvState, null);
          return { messages: [{ text: reply }], state: nextConvState, tmsUpdated };
        }
      } catch (err) {
        logger.error("tms_write_back_error", {
          awb: shipment.awb,
          action: pendingAction.type,
          error: err instanceof Error ? err.message : "unknown",
        }, known);
        const retryMsg =
          detectedLang === "hi"
            ? "क्षमा करें, अभी हमारा सिस्टम अपडेट करते समय अस्थायी समस्या आई। हमारी टीम इसे तुरंत जांच रही है।"
            : detectedLang === "ta"
              ? "மன்னிக்கவும், கணினியில் தற்காலிக சிக்கல் உள்ளது. எங்கள் குழு உடனே சரிசெய்யும்."
              : detectedLang === "hinglish"
                ? "Maaf kijiye, system update mein temporary dikkat aa gayi. Hamari team ise turant dekh rahi hai."
                : "Sorry, we hit a temporary issue syncing with our delivery system. We've saved your confirmation and our team will finalize it shortly.";
        const reply = await sendAgentReply(retryMsg, ConversationState.awaiting_confirmation, pendingAction);
        return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
      }
    }

    if (isExplicitRejection(text)) {
      const validDates = getValidReattemptDates(now);
      const reply = await sendAgentReply(
        askForMissingDetails(detectedLang, { needDate: true, needSlot: true, validDates }),
        ConversationState.active,
        null
      );
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }
  }

  // 5. Extract structured intents deterministically (+ optional LLM boost using PII-masked text)
  const validDates = getValidReattemptDates(now);

  // Per-brand policy (G2: BrandConfig enforcement)
  const brandConfig = (shipment as { brand?: { allowPrepaidSwitch?: boolean; toneGuidelines?: string | null } | null }).brand ?? null;
  const allowPrepaidSwitch = brandConfig?.allowPrepaidSwitch !== false;
  const toneGuidelines = brandConfig?.toneGuidelines ?? null;

  const prepaidDisabledMsg = (): string => {
    if (detectedLang === "hi") {
      return "क्षमा करें, इस ब्रांड के ऑर्डर के लिए प्रीपेड में बदलने की सुविधा उपलब्ध नहीं है। क्या आप डिलीवरी दोबारा शेड्यूल करना चाहेंगे, पता अपडेट करना चाहेंगे, या ऑर्डर वापस (RTO) करना चाहेंगे?";
    }
    if (detectedLang === "ta") {
      return "மன்னிக்கவும், இந்த பிராண்ட் ஆர்டருக்கு ப்ரீபெய்ட் மாற்றம் அனுமதிக்கப்படவில்லை. மீண்டும் டெலிவரி தேதி திட்டமிடலாமா, முகவரியைப் புதுப்பிக்கலாமா, அல்லது RTO செய்யலாமா?";
    }
    if (detectedLang === "hinglish") {
      return "Maaf kijiye, is brand ke order ke liye prepaid switch available nahi hai. Kya aap delivery reschedule, address update, ya RTO karna chahenge?";
    }
    return "Sorry, switching to prepaid isn't enabled for this brand's order. Would you like to reschedule delivery, update your address, or confirm returning the order (RTO)?";
  };

  // Check prepaid request
  if (wantsPrepaid(text)) {
    if (!allowPrepaidSwitch) {
      const reply = await sendAgentReply(prepaidDisabledMsg(), ConversationState.active, null);
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }
    const pending: PendingAction = { type: "prepaid" };
    const reply = await sendAgentReply(
      summarizePendingAction(pending, detectedLang),
      ConversationState.awaiting_confirmation,
      pending
    );
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.awaiting_confirmation },
    });
    return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
  }

  // Check address correction + 6-digit pincode serviceability
  const addrParts = extractAddressParts(text);
  const hadPartialAddress = pendingAction?.type === "address_update" && Boolean(pendingAction.line1) && !pendingAction.pincode;
  if (addrParts.pincode || addrParts.line1) {
    if (!addrParts.pincode) {
      const partialPending: PendingAction = {
        type: "address_update",
        line1: addrParts.line1 || pendingAction?.line1 || undefined,
        landmark: addrParts.landmark ?? pendingAction?.landmark ?? undefined,
        city: addrParts.city ?? pendingAction?.city ?? undefined,
      };
      const askPin =
        detectedLang === "hi"
          ? "धन्यवाद! कृपया अपने नए पते के लिए 6-अंकों का पिनकोड भी भेजें ताकि हम सेवा योग्यता जांच सकें।"
          : detectedLang === "ta"
            ? "நன்றி! சேவைத் தகுதியைச் சரிபார்க்க 6 இலக்க பின்கோடையும் அனுப்பவும்."
            : detectedLang === "hinglish"
              ? "Shukriya! Serviceability check karne ke liye kripya 6-digit pincode bhi bhej dein."
              : "Thanks! Could you also share the 6-digit pincode so I can check serviceability for this address?";
      const reply = await sendAgentReply(askPin, ConversationState.active, partialPending);
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }

    let serviceable = true;
    let checkFailed = false;
    if (tms) {
      try {
        const pc = await tms.checkPincode(addrParts.pincode);
        serviceable = Boolean(pc.valid && pc.serviceable);
        await prisma.timelineEvent.create({
          data: {
            shipmentId: shipment.id,
            conversationId: conv.id,
            type: TimelineEventType.pincode_checked,
            summary: `Pincode ${addrParts.pincode} checked: ${serviceable ? "serviceable" : "not serviceable"}`,
            payload: { pincode: addrParts.pincode, valid: pc.valid, serviceable },
          },
        });
      } catch (err) {
        checkFailed = true;
        serviceable = false;
        logger.warn("pincode_check_failed", { pincode: addrParts.pincode, error: err instanceof Error ? err.message : "unknown" });
      }
    }

    if (checkFailed) {
      const partialPending: PendingAction = {
        type: "address_update",
        line1: hadPartialAddress ? pendingAction.line1 : addrParts.line1 || shipment.addressLine1 || "Updated Address",
        landmark: (hadPartialAddress ? pendingAction.landmark : addrParts.landmark) ?? undefined,
        city: (hadPartialAddress ? pendingAction.city : addrParts.city) ?? shipment.city ?? undefined,
      };
      const retryPinMsg =
        detectedLang === "hi"
          ? `क्षमा करें, अभी पिनकोड ${addrParts.pincode} की सेवा योग्यता जांच नहीं हो पाई। कृपया थोड़ी देर में फिर से कोशिश करें या कोई अन्य पिनकोड भेजें।`
          : detectedLang === "ta"
            ? `மன்னிக்கவும், தற்போது பின்கோடு ${addrParts.pincode} சேவைத் தகுதியைச் சரிபார்க்க முடியவில்லை. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.`
            : detectedLang === "hinglish"
              ? `Maaf kijiye, abhi pincode ${addrParts.pincode} ki serviceability check nahi ho paayi. Kripya thodi der baad dobara bhejein.`
              : `Sorry, I couldn't verify serviceability for pincode ${addrParts.pincode} right now due to a temporary system issue. Please try again in a moment.`;
      const reply = await sendAgentReply(retryPinMsg, ConversationState.active, partialPending);
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }

    if (!serviceable) {
      await prisma.shipment.update({
        where: { id: shipment.id },
        data: { pincodeServiceable: false },
      });
      const reply = await sendAgentReply(unserviceableMessage(addrParts.pincode, detectedLang), ConversationState.active, null);
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }

    const pending: PendingAction = {
      type: "address_update",
      line1: hadPartialAddress
        ? (pendingAction.line1 || shipment.addressLine1 || "Updated Address")
        : (addrParts.line1 || shipment.addressLine1 || "Updated Address"),
      landmark: (hadPartialAddress ? (pendingAction.landmark ?? addrParts.landmark) : addrParts.landmark) ?? undefined,
      city: (hadPartialAddress ? (pendingAction.city ?? addrParts.city) : addrParts.city) ?? shipment.city ?? undefined,
      pincode: addrParts.pincode,
      pincodeServiceable: true,
    };
    const reply = await sendAgentReply(
      summarizePendingAction(pending, detectedLang, shipment.addressLine1),
      ConversationState.awaiting_confirmation,
      pending
    );
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.awaiting_confirmation, pincodeServiceable: true },
    });
    return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
  }

  // Check re-attempt date + slot
  const dateParsed = extractRequestedDate(text, now);
  const slotParsed = extractRequestedSlot(text);
  if (dateParsed.invalidReason) {
    const reply = await sendAgentReply(
      askForMissingDetails(detectedLang, { invalidDateReason: dateParsed.invalidReason, validDates }),
      ConversationState.active,
      null
    );
    return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
  }
  if (dateParsed.date && slotParsed) {
    const pending: PendingAction = { type: "reattempt", date: dateParsed.date, slot: slotParsed };
    const reply = await sendAgentReply(
      summarizePendingAction(pending, detectedLang),
      ConversationState.awaiting_confirmation,
      pending
    );
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.awaiting_confirmation },
    });
    return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
  }
  if (dateParsed.date && !slotParsed) {
    const reply = await sendAgentReply(
      askForMissingDetails(detectedLang, { needSlot: true, validDates }),
      ConversationState.active,
      { type: "reattempt", date: dateParsed.date }
    );
    return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
  }
  if (slotParsed && !dateParsed.date) {
    // If previous turn captured a date, combine them!
    if (pendingAction?.type === "reattempt" && pendingAction.date) {
      const pending: PendingAction = { type: "reattempt", date: pendingAction.date, slot: slotParsed };
      const reply = await sendAgentReply(
        summarizePendingAction(pending, detectedLang),
        ConversationState.awaiting_confirmation,
        pending
      );
      await prisma.shipment.update({
        where: { id: shipment.id },
        data: { status: ShipmentStatus.awaiting_confirmation },
      });
      return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
    }
    const reply = await sendAgentReply(
      askForMissingDetails(detectedLang, { needDate: true, validDates }),
      ConversationState.active,
      { type: "reattempt", slot: slotParsed }
    );
    return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
  }

  // Check explicit refusal / cancellation -> confirm RTO (or politely close)
  if (isExplicitRejection(text)) {
    const pending: PendingAction = { type: "rto", reason: "customer_refused" };
    const reply = await sendAgentReply(
      summarizePendingAction(pending, detectedLang),
      ConversationState.awaiting_confirmation,
      pending
    );
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: { status: ShipmentStatus.awaiting_confirmation },
    });
    return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
  }

  // 6. Optional LLM call (receives ONLY masked text!)
  // Uses structured fields (intent/date/slot/pincode) while still enforcing every deterministic rule & confirmation gate.
  const llmResult = await analyzeWithLlm({
    language: detectedLang,
    failureReason: shipment.failureReason,
    validDates,
    hasPendingAction: Boolean(pendingAction),
    pendingActionSummary: pendingAction ? JSON.stringify(pendingAction) : undefined,
    toneGuidelines,
    allowPrepaidSwitch,
    maskedHistory: conv.messages.map((m) => ({
      role: m.role === MessageRole.customer ? "customer" : "agent",
      text: m.maskedText ?? maskPII(m.text, known),
    })),
    maskedCustomerMessage: maskedCustomer,
  });

  if (llmResult) {
    if (llmResult.intent === "reattempt" && llmResult.date && llmResult.slot) {
      const validSlot = ["morning", "afternoon", "evening"].includes(llmResult.slot);
      if (validSlot && isValidReattemptDate(llmResult.date, now)) {
        const pending: PendingAction = { type: "reattempt", date: llmResult.date, slot: llmResult.slot };
        const reply = await sendAgentReply(
          summarizePendingAction(pending, detectedLang),
          ConversationState.awaiting_confirmation,
          pending
        );
        await prisma.shipment.update({
          where: { id: shipment.id },
          data: { status: ShipmentStatus.awaiting_confirmation },
        });
        return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
      }
    }

    if (llmResult.intent === "prepaid") {
      if (!allowPrepaidSwitch) {
        const reply = await sendAgentReply(prepaidDisabledMsg(), ConversationState.active, null);
        return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
      }
      const pending: PendingAction = { type: "prepaid" };
      const reply = await sendAgentReply(
        summarizePendingAction(pending, detectedLang),
        ConversationState.awaiting_confirmation,
        pending
      );
      await prisma.shipment.update({
        where: { id: shipment.id },
        data: { status: ShipmentStatus.awaiting_confirmation },
      });
      return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
    }

    if (llmResult.intent === "refuse" || llmResult.intent === "not_ordered") {
      const pending: PendingAction = {
        type: "rto",
        reason: llmResult.intent === "not_ordered" ? "not_ordered" : "customer_refused",
      };
      const reply = await sendAgentReply(
        summarizePendingAction(pending, detectedLang),
        ConversationState.awaiting_confirmation,
        pending
      );
      await prisma.shipment.update({
        where: { id: shipment.id },
        data: { status: ShipmentStatus.awaiting_confirmation },
      });
      return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
    }

    if (llmResult.intent === "address_update" && llmResult.pincode && /^\d{6}$/.test(llmResult.pincode)) {
      let serviceable = true;
      let checkFailed = false;
      if (tms) {
        try {
          const pc = await tms.checkPincode(llmResult.pincode);
          serviceable = Boolean(pc.valid && pc.serviceable);
          await prisma.timelineEvent.create({
            data: {
              shipmentId: shipment.id,
              conversationId: conv.id,
              type: TimelineEventType.pincode_checked,
              summary: `Pincode ${llmResult.pincode} checked: ${serviceable ? "serviceable" : "not serviceable"}`,
              payload: { pincode: llmResult.pincode, valid: pc.valid, serviceable },
            },
          });
        } catch (err) {
          checkFailed = true;
          serviceable = false;
          logger.warn("pincode_check_failed", { pincode: llmResult.pincode, error: err instanceof Error ? err.message : "unknown" });
        }
      }
      if (checkFailed) {
        const reply = await sendAgentReply(
          `Sorry, I couldn't verify serviceability for pincode ${llmResult.pincode} right now. Please try again in a moment.`,
          ConversationState.active,
          pendingAction ?? null
        );
        return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
      }
      if (!serviceable) {
        await prisma.shipment.update({
          where: { id: shipment.id },
          data: { pincodeServiceable: false },
        });
        const reply = await sendAgentReply(unserviceableMessage(llmResult.pincode, detectedLang), ConversationState.active, null);
        return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
      }
      if (serviceable) {
        const pending: PendingAction = {
          type: "address_update",
          line1: llmResult.line1 || pendingAction?.line1 || shipment.addressLine1 || "Updated Address",
          landmark: llmResult.landmark ?? pendingAction?.landmark ?? undefined,
          city: pendingAction?.city ?? shipment.city ?? undefined,
          pincode: llmResult.pincode,
          pincodeServiceable: true,
        };
        const reply = await sendAgentReply(
          summarizePendingAction(pending, detectedLang, shipment.addressLine1),
          ConversationState.awaiting_confirmation,
          pending
        );
        await prisma.shipment.update({
          where: { id: shipment.id },
          data: { status: ShipmentStatus.awaiting_confirmation, pincodeServiceable: true },
        });
        return { messages: [{ text: reply }], state: ConversationState.awaiting_confirmation, tmsUpdated: false };
      }
    }

    if (llmResult.reply) {
      const reply = await sendAgentReply(llmResult.reply, ConversationState.active, null);
      return { messages: [{ text: reply }], state: ConversationState.active, tmsUpdated: false };
    }
  }

  // 7. Safe multilingual fallback
  const fallbackReply = await sendAgentReply(
    askForMissingDetails(detectedLang, { needDate: true, needSlot: true, validDates }),
    ConversationState.active,
    null
  );
  return { messages: [{ text: fallbackReply }], state: ConversationState.active, tmsUpdated: false };
}

/**
 * Sends at most ONE reminder per conversation when there has been no customer reply.
 */
export async function sendSingleReminder(conversationId: string): Promise<boolean> {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { shipment: true },
  });
  if (!conv) return false;
  if (conv.reminderSent || conv.humanTakeover || conv.lastCustomerReplyAt) return false;
  if (conv.state !== ConversationState.active) return false;

  const lang = conv.language as Language;
  const awb = conv.shipment.awb;
  const text =
    lang === "hi"
      ? `याद दिलाना: हम अभी भी आपके ऑर्डर (${awb}) के लिए आपके जवाब की प्रतीक्षा कर रहे हैं। कृपया नई तारीख/समय या सही पता साझा करें। (बंद करने के लिए STOP लिखें।)`
      : lang === "ta"
        ? `நினைவூட்டல்: உங்கள் ஆர்டர் (${awb}) குறித்து உங்கள் பதிலுக்காகக் காத்திருக்கிறோம். புதிய தேதி/நேரம் அல்லது சரியான முகவரியைப் பகிரவும். (நிறுத்த STOP என அனுப்பவும்.)`
        : lang === "hinglish"
          ? `Reminder: hum abhi bhi aapke order (${awb}) ke liye aapke reply ka wait kar rahe hain. Kripya nayi date/slot ya sahi address share karein. (Band karne ke liye STOP likhein.)`
          : `Friendly reminder: we're still waiting to confirm next steps for your order (${awb}). Reply with a preferred date & slot or updated address so we can deliver it soon. (Reply STOP to opt out.)`;

  const known = getKnownPII(conv.shipment);
  await prisma.message.create({
    data: {
      conversationId: conv.id,
      role: MessageRole.agent,
      text,
      maskedText: maskPII(text, known),
      metadata: { reminder: true },
    },
  });
  await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      reminderSent: true,
      reminderDueAt: null,
      humanTakeover: true,
      state: ConversationState.human_takeover,
    },
  });
  await prisma.timelineEvent.createMany({
    data: [
      {
        shipmentId: conv.shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.reminder_sent,
        summary: `Single reminder sent in ${lang}`,
      },
      {
        shipmentId: conv.shipment.id,
        conversationId: conv.id,
        type: TimelineEventType.human_takeover,
        summary: "No reply after 1 reminder — handed off to ops desk",
        payload: { enabled: true, reason: "no_reply_after_reminder" },
      },
    ],
  });
  return true;
}
