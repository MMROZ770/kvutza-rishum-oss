// The wording of a one-time code sent by SMS or e-mail (src/main.mjs sends them; WhatsApp uses the Meta template instead).
// Decision 24.11 ("a message with a code or a link"): the validity stays, no "if you did not ask, ignore it" sentence.

/** the sign-in code of the registration system (valid for 30 minutes, CODE_TTL_MS in src/server.mjs) */
export const loginCodeText = code => `קוד הכניסה למערכת הרישום: ${code}\nהקוד תקף ל־30 דקות.`;

/** round 22: the parents' portal's own sign-in code, sent from here by SMS to an Israeli number (the portal's code is valid for 30 minutes) */
export const portalCodeText = code => `קוד הכניסה לאזור האישי של ישיבת תומכי תמימים 770: ${code}\nהקוד תקף ל־30 דקות.`;

/** the verification code of a new-students form (valid for 10 minutes, CODE_TTL_MS in src/adm-public.mjs) */
export const admissionCodeText = code => `קוד האימות לטופס של ישיבת תומכי תמימים 770: ${code}\nהקוד תקף ל־10 דקות.`;
