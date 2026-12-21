/**
 * How a website signs its logged-in user for the widget (issue #514). The
 * secret stays on the site's server; the page only gets id + signature.
 * Never interpolate the secret here: this text is shown and copied.
 */
export const IDENTITY_SIGNING_GUIDE = `// 1. On your server (never in the browser)
import { createHmac } from "node:crypto";

const signature = createHmac("sha256", process.env.BAYNUN_IDENTITY_SECRET)
  .update(userId)
  .digest("hex");

<!-- 2. In the page, before widget.js (leave it out when logged out) -->
<script>
  window.BaynunWidgetConfig = {
    identity: { userId: "USER_ID", signature: "SIGNATURE" },
  };
</script>

<!-- 3. On login or logout without a page reload -->
<script>
  window.BaynunWidgetConfig.identity = newIdentity; // or delete it on logout
  window.BaynunWidget.reset();
</script>`;
