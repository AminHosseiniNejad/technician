/** Mock customer branding: in memory, the logo as an object URL of the chosen file. Starts empty (product logo). */
import type { Branding, User } from '@technician/api-contract';
import { ApiRequestError, type Api } from '../client';

type BrandingApi = Pick<
  Api,
  | 'getBranding'
  | 'saveBranding'
  | 'removeBrandingLogo'
  | 'authMethods'
  | 'assistantStatus'
  | 'setAssistant'
  | 'askAssistant'
  | 'assistantConversations'
  | 'assistantConversation'
  | 'rateAssistant'
  | 'saveAssistantToLogbook'
  | 'decideAssistantHold'
  | 'getWatchdog'
  | 'saveWatchdog'
  | 'assistantActivity'
  | 'assistantActivityDetail'
  | 'listAutomations'
  | 'createAutomation'
  | 'updateAutomation'
  | 'deleteAutomation'
  | 'runAutomation'
  | 'rotateAutomationToken'
  | 'automationRuns'
  | 'listAnnexes'
  | 'createAnnex'
  | 'getAnnex'
  | 'saveAnnexSection'
  | 'submitAnnex'
  | 'signAnnex'
  | 'annexHtmlUrl'
  | 'logbookConversationUrl'
  | 'aiUsage'
  | 'setAiCredit'
  | 'listDocumentDrafts'
  | 'createDocumentDraft'
  | 'getDocumentDraft'
  | 'saveDocumentDraft'
  | 'publishDocumentDraft'
  | 'deleteDocumentDraft'
>;

const noAnnex = () => new ApiRequestError(501, 'not-in-demo', 'Maintenance annexes are not available in the demo');

/** The demo has no AI provider: the assistant shows as not available. */
const noAi = () => new ApiRequestError(503, 'assistant-off', 'The assistant is not available in the demo');

const TYPES = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'image/gif'];

export function createBranding(deps: { needAdmin: () => User; delay: (ms?: number) => Promise<unknown> }): { api: BrandingApi } {
  let state: Branding = {};
  const api: BrandingApi = {
    async authMethods() {
      return { local: true, sso: null };
    },
    async assistantStatus() {
      return { available: false, enabled: false, provider: null };
    },
    async setAssistant() {
      throw new ApiRequestError(409, 'not-configured', 'No AI provider is configured on the server');
    },
    async askAssistant() {
      throw noAi();
    },
    async assistantConversations() {
      return [];
    },
    async assistantConversation() {
      throw noAi();
    },
    async rateAssistant() {
      throw noAi();
    },
    async saveAssistantToLogbook() {
      throw noAi();
    },
    async decideAssistantHold() {
      throw noAi();
    },
    async getWatchdog() {
      return { rules: [] };
    },
    async saveWatchdog() {
      throw noAi();
    },
    async assistantActivity() {
      return [];
    },
    async assistantActivityDetail() {
      throw noAi();
    },
    async listAutomations() {
      return [];
    },
    async createAutomation() {
      throw noAi();
    },
    async updateAutomation() {
      throw noAi();
    },
    async deleteAutomation() {
      throw noAi();
    },
    async runAutomation() {
      throw noAi();
    },
    async rotateAutomationToken() {
      throw noAi();
    },
    async automationRuns() {
      return [];
    },
    async listAnnexes() {
      return [];
    },
    async createAnnex() {
      throw noAnnex();
    },
    async getAnnex() {
      throw noAnnex();
    },
    async saveAnnexSection() {
      throw noAnnex();
    },
    async submitAnnex() {
      throw noAnnex();
    },
    async signAnnex() {
      throw noAnnex();
    },
    annexHtmlUrl: () => '#',
    logbookConversationUrl: () => '#',
    async aiUsage() {
      throw noAi();
    },
    async setAiCredit() {
      throw noAi();
    },
    async listDocumentDrafts() {
      return [];
    },
    async createDocumentDraft() {
      throw noAi();
    },
    async getDocumentDraft() {
      throw noAi();
    },
    async saveDocumentDraft() {
      throw noAi();
    },
    async publishDocumentDraft() {
      throw noAi();
    },
    async deleteDocumentDraft() {
      throw noAi();
    },
    async getBranding() {
      await deps.delay(40);
      return { ...state };
    },
    async saveBranding({ companyName, logo }) {
      deps.needAdmin();
      await deps.delay();
      if (logo) {
        if (!TYPES.includes(logo.type)) throw new ApiRequestError(400, 'bad-request', 'logo: use a PNG, JPEG, SVG, WebP or GIF image');
        if (logo.size > 1024 * 1024) throw new ApiRequestError(413, 'too-large', 'logo: at most 1 MB');
        if (state.logoUrl?.startsWith('blob:')) URL.revokeObjectURL(state.logoUrl);
        state = { ...state, logoUrl: URL.createObjectURL(logo), logoWidth: undefined, logoHeight: undefined };
      }
      if (companyName !== undefined) state = { ...state, companyName: companyName.trim() || undefined };
      state = { ...state, updatedAt: new Date().toISOString() };
      return { ...state };
    },
    async removeBrandingLogo() {
      deps.needAdmin();
      await deps.delay();
      if (state.logoUrl?.startsWith('blob:')) URL.revokeObjectURL(state.logoUrl);
      state = { companyName: state.companyName, updatedAt: new Date().toISOString() };
      return { ...state };
    },
  };
  return { api };
}
