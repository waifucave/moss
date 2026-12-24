// THE MODEL MOSS BRINGS: Liquid AI's LFM3-VL 2B (the owner, 2026-12-22), downloaded once at the first start and kept in the home (`files.ts`; the
// owner, 2026-12-24). The agent SDK runs any model llama.cpp runs and names none (its `docs/local-model.md`); which one, its files by address and
// SHA-256, its licence and its own facts are here.
//
// The files are the maker's, unchanged, in a release of our own (its licence lets them be passed on with its text beside them): a person's computer asks
// GitHub, as for MOSS's updates, and nobody else. `.github/workflows/local-model.yml` made that release from the maker's own files (`makerUrl`).
//
// Changing the model is changing this one constant, and making its release: the notice, the engine's flags and what the lists say of it follow.
const REPOSITORY = "LiquidAI/LFM3-VL-2B-GGUF";
const REVISION = "1add221a5ea6c047fcf1eaaf2d247939d7cf8849";
const ID = "lfm3-vl-2b";
const GIB = 1024 ** 3;

/** The release that holds the files: a pre-release, never the latest one. */
export const LOCAL_MODEL_RELEASE = { repo: "waifucave/moss", tag: `local-model-${ID}-${REVISION.slice(0, 8)}` };
const file = (name: string, bytes: number, sha256: string) => ({ name, url: `https://github.com/${LOCAL_MODEL_RELEASE.repo}/releases/download/${LOCAL_MODEL_RELEASE.tag}/${name}`, bytes, sha256 });

export const MOSS_LOCAL_MODEL = {
  id: ID,
  displayName: "LFM3-VL 2B",
  repository: REPOSITORY,
  revision: REVISION,
  license: { name: "LFM Open License v1.0", url: `https://huggingface.co/${REPOSITORY}/blob/${REVISION}/LICENSE`, file: file("LICENSE", 10_574, "30adf9d6478191fb87f2424f63ba0728598335aaf99cd2848ef17e8e545fe94b") },
  weights: file("LFM3-VL-2B-QAD-Q4_0.gguf", 1_049_615_648, "621c455376cb96a20891697deb9975c6fb47dd5ea98ed3ad1f3b7e8f24f0b1e6"),
  vision: file("mmproj-LFM3-VL-2B-Q8_0.gguf", 203_031_872, "c5c5b58d544a18da919172d2d0368090ea1a4a351b6feb7f8a326a264a5918ab"),
  /** The context it is run with, so also the number a session compacts by. */
  contextTokens: 16_384,
  /** The maker's own recommendation. */
  sampling: { temperature: 0.1, topK: 50, topP: 1, minP: 0, repeatPenalty: 1.1 },
  /** Below this it is never tried; and not now, while less than that is free. */
  minTotalMemoryBytes: 6 * GIB,
  minFreeMemoryBytes: 2 * GIB,
};
/** What its licence leaves out, said to the person where the model is set. */
export const LOCAL_MODEL_LIMIT = "Its licence doesn't cover commercial use by companies with a yearly revenue of 10 million US dollars or more.";
export type LocalModelFacts = Omit<typeof MOSS_LOCAL_MODEL, "vision"> & { vision?: (typeof MOSS_LOCAL_MODEL)["vision"] };

/** Where the maker keeps a file of the model: what our release is made from. */
export const makerUrl = (name: string): string => `https://huggingface.co/${REPOSITORY}/resolve/${REVISION}/${name}`;
