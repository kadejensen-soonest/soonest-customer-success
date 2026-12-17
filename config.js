// Public settings for the browser. None of these are secrets:
// - The Supabase publishable key is protected by the row level security rules in supabase/schema.sql.
// - The Google values only work from https://soonest-customer-success.vercel.app (the API key is
//   restricted to that site and to the Google Picker API, and the sign-in client is Internal to Soonest).
window.CS_CONFIG = {
  url: "https://ipiwmluscgvkbpzahias.supabase.co",
  key: "sb_publishable_HqLqwNbigQ-D29FtvawIwA_EL0yHSAi",
  domain: "getsoonest.com",
  domains: ["getsoonest.com", "soonest.io"],
  google: {
    clientId: "985116354488-2jjn9d8f0su7nh9kvadsveo15q15iquu.apps.googleusercontent.com",
    apiKey: "AIzaSyCfSDD2DyMs9Yy2Sxe41pTOs7i-S8tYuWE",
    appId: "985116354488"
  }
};
