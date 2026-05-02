// Global type augmentation. We attach `statusCode` to thrown Errors so the
// top-level handler can map them to HTTP responses without a custom subclass.
interface Error {
  statusCode?: number;
}

declare module "convex/browser" {
  export class ConvexHttpClient {
    constructor(url: string);
    query(name: any, args: any): Promise<any>;
    mutation(name: any, args: any): Promise<any>;
  }
}

// Convex generated module is created at deploy time and gitignored locally.
declare module "*/convex/_generated/api.js" {
  export const api: any;
}
