import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError, type DinghyApi } from "./api";
import { type PushRegistration, type PushStatus, registerForPush } from "./notifications";

export function usePush(
  api: DinghyApi,
  scopeKey: string,
  scopeRef: RefObject<string>,
  handleFailure: (failure: unknown) => Promise<void>,
) {
  const [pushStatus, setPushStatus] = useState<PushStatus>("checking");
  const push = useRef<PushRegistration | null>(null);
  const pushRequest = useRef(0);
  const syncPush = useCallback(
    async (requestPermission: boolean) => {
      const request = ++pushRequest.current;
      setPushStatus("checking");
      try {
        if (push.current) {
          const registration = push.current;
          const status = await registration.refresh(requestPermission);
          if (pushRequest.current !== request || scopeRef.current !== scopeKey) return;
          if (status === "denied" || status === "unavailable") {
            await registration.unregister();
            if (push.current === registration) push.current = null;
          }
          if (pushRequest.current === request && scopeRef.current === scopeKey) {
            setPushStatus(status);
          }
          return;
        }
        const setup = await registerForPush(api, requestPermission);
        if (pushRequest.current !== request || scopeRef.current !== scopeKey) {
          setup.registration?.dispose();
          return;
        }
        push.current = setup.registration;
        setPushStatus(setup.status);
      } catch (failure) {
        if (pushRequest.current !== request || scopeRef.current !== scopeKey) return;
        if (
          failure instanceof ApiError &&
          failure.status === 409 &&
          failure.code === "push_unavailable"
        ) {
          setPushStatus("unavailable");
          return;
        }
        if (failure instanceof ApiError && failure.status === 401) {
          await handleFailure(failure);
          return;
        }
        setPushStatus("error");
      }
    },
    [api, handleFailure, scopeKey, scopeRef],
  );

  const disposePush = useCallback(() => {
    pushRequest.current += 1;
    push.current?.dispose();
    push.current = null;
  }, []);

  useEffect(() => {
    void syncPush(true);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncPush(false);
    });
    return () => {
      appState.remove();
      disposePush();
    };
  }, [disposePush, syncPush]);

  return { pushStatus, syncPush, disposePush };
}
