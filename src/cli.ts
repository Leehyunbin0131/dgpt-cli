#!/usr/bin/env node
// Entry point under Node. The standalone binary starts at binary/cli.ts.
import { patchPiOnLoad } from "./patch-on-load.ts";

patchPiOnLoad();
// Not a static import: main.ts loads pi, which has to happen after the hook is in place.
await import("./main.ts");
