// SPDX-License-Identifier: GPL-3.0-or-later
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { requestForm } from "@earendil-works/pi-roam/v1/web";
import { PublishApproval } from "./contract.ts";

export default defineFacet((_host, self) => {
  requestForm(self, PublishApproval);
});
