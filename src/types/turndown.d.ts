declare module "turndown" {
  export interface TurndownOptions {
    headingStyle?: string;
    codeBlockStyle?: string;
    bulletListMarker?: string;
  }
  export interface TurndownRule {
    filter: unknown;
    replacement: (content: string, node: any) => string;
  }
  export default class TurndownService {
    constructor(options?: TurndownOptions);
    use(plugin: unknown): this;
    addRule(key: string, rule: TurndownRule): this;
    turndown(input: string): string;
  }
}

declare module "@joplin/turndown-plugin-gfm" {
  export const gfm: unknown;
}
