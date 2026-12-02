/**
 * The finance RPC wrappers the screens call. Tests provide a fake-client
 * instance (the real `createFinanceApi`, so input checks, parsing and error
 * mapping stay the real ones).
 */
import { createContext, useContext } from "react";
import { financeApi, type FinanceApi } from "@/lib/finance";

export const FinanceApiContext = createContext<FinanceApi>(financeApi);

export function useFinanceApi(): FinanceApi {
  return useContext(FinanceApiContext);
}
