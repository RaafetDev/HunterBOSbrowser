// @ts-nocheck
/**
 * HunterBOSbrowser — TypeScript type definitions.
 */

export type CaptchaType =
  | 'RecaptchaV3TaskProxyless'
  | 'RecaptchaV3TaskProxylessM1'
  | 'RecaptchaV3TaskProxylessM1S7'
  | 'RecaptchaV3TaskProxylessM1S9'
  | 'RecaptchaV3EnterpriseTask'
  | 'RecaptchaV3EnterpriseTaskM1'
  | 'NoCaptchaTaskProxyless'
  | 'RecaptchaV2TaskProxyless'
  | 'RecaptchaV2EnterpriseTaskProxyless'
  | 'HCaptchaTaskProxyless'
  | 'TurnstileTaskProxyless'
  | 'TurnstileTaskProxylessM1';

export interface CaptchaTask {
  id: string;
  type: CaptchaType;
  websiteURL: string;
  websiteKey: string;
  pageAction?: string;
  isInvisible?: boolean;
  enterprisePayload?: string;
  createdAt: number;
  status: 'pending' | 'processing' | 'ready' | 'failed';
  solution?: {
    gRecaptchaResponse?: string;
    token?: string;
  };
  error?: string;
}

export interface BrowserSession {
  id: string;
  createdAt: number;
  lastAccessed: number;
  pageUrl: string | null;
}

export interface SolveResult {
  ok: boolean;
  solution?: {
    gRecaptchaResponse?: string;
    token?: string;
  };
  error?: {
    code: string;
    message: string;
  };
}

export interface MCPToolResult {
  content: Array<{
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  isError?: boolean;
}
