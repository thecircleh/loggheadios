// NPS ("How likely are you to recommend Loggerhead?") — call npsMoment('<moment>') right after
// something went well; NpsPrompt (mounted once in App.js) decides whether to ask.
// Most moments don't ask: a random draw, a local cool-down, and the server's pacing
// (routes/surveyRoutes.js: account age, once a month at most, "Don't ask me again") all gate it.
export const NPS_EVENT = 'lh:nps-moment';
export const NPS_STORE_KEY = 'lh_nps_v1';

export function npsMoment(moment = 'other') {
  try {
    window.dispatchEvent(new CustomEvent(NPS_EVENT, { detail: { moment } }));
  } catch {
    /* old browser: skip */
  }
}
