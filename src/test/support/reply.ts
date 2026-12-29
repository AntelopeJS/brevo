import { AxiosHeaders, type AxiosResponse } from "axios";

import type { BrevoBatchResponse } from "../../implementations/email/client";

export function brevoReply(
  status: number,
  data: BrevoBatchResponse,
): AxiosResponse<BrevoBatchResponse> {
  return {
    status,
    data,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}
