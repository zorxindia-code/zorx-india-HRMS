// Where this backend is running. Render (long-running Node process, src/server.js)
// and Vercel (serverless Express function, index.js → src/serverless.js) share the
// same app; the few places that must behave differently ask here.

/** True inside a Vercel Function (Vercel sets VERCEL=1 at build and run time). */
export const isVercel = () => Boolean(process.env.VERCEL);

/** "vercel" | "render" | null (local development / tests). */
export function platformName() {
  if (isVercel()) return 'vercel';
  if (process.env.RENDER) return 'render';
  return null;
}

/** The deployed git commit / branch, from whichever platform set it (no secrets). */
export function deploymentInfo() {
  const commit = process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT || null;
  const branch = process.env.RENDER_GIT_BRANCH || process.env.VERCEL_GIT_COMMIT_REF || null;
  return { commit: commit ? commit.slice(0, 7) : null, branch, platform: platformName() };
}
