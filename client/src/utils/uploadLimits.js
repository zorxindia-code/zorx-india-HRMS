// Upload size limits — the same values the API enforces (server/src/services/fileStorageService.js).
// Documents and payslips are 4 MB: uploads pass through a Vercel Function, whose
// request limit is 4.5 MB including the multipart framing.
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_DOCUMENT_LABEL = '4MB';
export const MAX_PROFILE_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_PROFILE_PHOTO_LABEL = '2MB';
export const PROFILE_PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** Message shown when a request body is refused as too large (HTTP 413, possibly from the hosting edge with no JSON body). */
export const TOO_LARGE_MESSAGE = `This file is too large to upload. Please choose a file of ${MAX_DOCUMENT_LABEL} or less.`;
