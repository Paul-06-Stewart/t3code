import { createVisualDiffEnvironmentAtoms } from "@t3tools/client-runtime/state/visual-diff";

import { connectionAtomRuntime } from "../connection/runtime";

export const visualDiffEnvironment = createVisualDiffEnvironmentAtoms(connectionAtomRuntime);
