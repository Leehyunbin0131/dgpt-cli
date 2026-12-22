// The D:GPT models dgpt ships with, shown until the gateway has listed the models of the user's key.
import type { DgptModel } from "./dgpt-gateway.ts";
import models from "./dgpt-models.json" with { type: "json" };

/** The shipped models by id. */
export const DGPT_MODELS = models as unknown as Readonly<Record<string, DgptModel>>;
