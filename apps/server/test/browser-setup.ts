import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWidget } from "../../../packages/widget/build.ts";
import { buildOperator } from "../../operator/build.ts";
import setup from "./global-setup.ts";

export async function buildBundles(directory: string) {
  await buildWidget(directory);
  await buildOperator(join(directory, "operator"));
}

// The files are read-only. Each server still gets its own database and upload directory.
export default async function setupBrowserTests() {
  const cleanUp = await setup();
  try {
    const directory = join(tmpdir(), "bundles");
    await buildBundles(directory);
    process.env.DINGHY_TEST_BUNDLES = directory;
    return cleanUp;
  } catch (error) {
    await cleanUp();
    throw error;
  }
}
