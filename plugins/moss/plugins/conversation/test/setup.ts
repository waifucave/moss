// First: a throwaway home for every test, and the real home's app folders guarded (packages/core/test/throwaway-home.ts).
import "../../../../../packages/core/test/throwaway-home";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();
