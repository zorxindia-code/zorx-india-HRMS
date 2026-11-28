// Vercel entry point (Express framework preset, root directory "server").
//
// Vercel uses the FIRST of app.js, index.js, server.js, src/app.js, src/index.js,
// src/server.js (.js/.mjs/.cjs/.ts…) that imports "express", and expects it to
// default-export the app. This file must therefore stay here, keep the import
// below, and no root-level app.* may be added (it would be picked first).
// Render does not use this file: it runs `npm start` → src/server.js.
import 'express';
import app from './src/serverless.js';

export default app;
