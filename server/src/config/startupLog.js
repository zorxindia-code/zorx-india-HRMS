import { env } from './env.js';
import { getMailProvider, mailConfigWarnings } from '../services/mailService.js';
import { testUserStartupProblem } from '../utils/virtualTestUser.js';

/** Start-up configuration summary (provider and cloud NAMES only — keys and secrets are never logged). */
export function logRuntimeConfig() {
  const testUserProblem = testUserStartupProblem();
  if (testUserProblem) console.error(`[auth] ERROR: the virtual test account is switched on but REFUSED as unsafe for production — ${testUserProblem}.`);
  console.log(`[mail] provider: ${getMailProvider() || 'none'}`);
  for (const w of mailConfigWarnings()) console.warn(`[mail] WARNING: ${w}`);
  if (env.cloudinary.enabled) {
    console.log(`[images] Cloudinary (cloud "${env.cloudinary.cloudName}", folder "${env.cloudinary.folder}")`);
  } else if (env.cloudinary.expected) {
    console.error(`[images] ERROR: Cloudinary is required but not usable — profile picture uploads are refused until fixed. ${env.cloudinary.problem}`);
  } else {
    console.warn(`[images] WARNING: Cloudinary not configured — profile pictures are stored on local disk (development only). ${env.cloudinary.problem}`);
  }
}
