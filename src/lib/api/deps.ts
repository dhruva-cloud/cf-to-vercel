import { classifyConstraint, createPicker } from "../ai/pick";
import { modelStatus } from "../ai/models";
import { createCloudFrontClient, readAwsEnv } from "../aws/reader";
import { readMirrorEnv } from "../vercel/mirror";
import type { Deps } from "./assess-handler";

/** The real dependencies, wired once for the route files. */
export const realDeps: Deps = {
  awsEnv: () => readAwsEnv(),
  awsClient: (roleArn) => createCloudFrontClient(roleArn),
  picker: () => createPicker(),
  modelStatus: () => modelStatus(),
  classify: (text) => classifyConstraint(text),
  mirrorEnv: () => readMirrorEnv(),
  fetch: (url, init) => fetch(url, init),
};
