// A program that rejects a promise nothing handles, and says a line 500 ms later if it is still running.
void Promise.reject(new Error("nothing handles this"));
setTimeout(() => console.log("still running 500 ms later"), 500);
