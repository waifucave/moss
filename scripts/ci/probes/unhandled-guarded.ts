// The same program, with the engine's guard installed first.
import { installUnhandledRejectionGuard } from "../../../packages/core/src/unhandled-rejections";

installUnhandledRejectionGuard();
void Promise.reject(new Error("nothing handles this"));
setTimeout(() => console.log("still running 500 ms later"), 500);
