import type { Config } from "../config.js";
import type { ChatModel } from "../core/types.js";
import { AnthropicModel, DEFAULT_ANTHROPIC_MODEL } from "./anthropic.js";
import { OfflineModel } from "./offline.js";
import { ReplayModel } from "./replay.js";

function baseModel(config: Config): ChatModel {
  return config.VERITY_PROVIDER === "anthropic"
    ? new AnthropicModel({ model: config.VERITY_MODEL, effort: config.VERITY_EFFORT })
    : new OfflineModel();
}

export function modelName(config: Config): string {
  return config.VERITY_PROVIDER === "anthropic"
    ? (config.VERITY_MODEL ?? DEFAULT_ANTHROPIC_MODEL)
    : new OfflineModel().name;
}

export function createModel(config: Config): ChatModel {
  if (config.VERITY_REPLAY === "off") return baseModel(config);
  // Pure replay never calls the provider, so it needs no client and no credentials.
  const inner = config.VERITY_REPLAY === "replay" ? null : baseModel(config);
  return new ReplayModel(inner, config.VERITY_CASSETTES, config.VERITY_REPLAY, modelName(config));
}

export { AnthropicModel, OfflineModel, ReplayModel };
