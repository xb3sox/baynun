/**
 * The hosting sentences the owner approved with the beta agreement (#118): the
 * app is in Ireland and not in Saudi Arabia. The claim tests drop exactly
 * these before looking for claims, so any other wording still fails them.
 */
const APPROVED = [
  "The app, database, files and background jobs are hosted in **Ireland**, with Vercel, Supabase and Amazon Web Services. They are not hosted in Saudi Arabia.",
  "Your data is hosted in Ireland with Vercel and Supabase, not in Saudi Arabia.",
  "Baynun is hosted in Ireland with Vercel and Supabase, not in Saudi Arabia.",
  "يُستضاف التطبيق وقاعدة البيانات والملفات والمهام الخلفية في **أيرلندا** لدى Vercel وSupabase وAmazon Web Services، وليست مستضافة في السعودية.",
  "تُستضاف بياناتك في أيرلندا لدى Vercel وSupabase. وهي ليست داخل السعودية.",
  "تُستضاف بيانات بَيْنُون في أيرلندا لدى Vercel وSupabase. وهي ليست داخل السعودية.",
] as const;

export const withoutApprovedHosting = (text: string) =>
  APPROVED.reduce<string>(
    (rest, sentence) => rest.replaceAll(sentence, ""),
    text,
  );
