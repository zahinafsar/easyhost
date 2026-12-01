import { Hono } from "hono";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { startTokenCheckout, tokenPurchaseStatus } from "../lib/billing.js";
import { payments } from "../lib/payments.js";
import { MAX_PURCHASE_TOKENS, MIN_PURCHASE_TOKENS, MIN_TOKENS_TO_BUILD, TOKEN_PRICE_CENTS } from "../lib/tokens.js";
import { validate } from "../lib/validator.js";
import { requireUser } from "../middleware/require-user.js";
import type { UserEnv } from "../lib/types.js";

const tokenCheckoutSchema = z.object({
  tokens: z.number({ message: "Choose how many tokens to buy" }).int("Tokens must be a whole number"),
});

export const tokenRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const account = await prisma.user.findUniqueOrThrow({
      where: { id: c.get("user").id },
      select: { tokenBalance: true, freeAiAppUsed: true, freeAiBuildUsed: true, billingCustomerId: true },
    });
    return c.json({
      balance: account.tokenBalance,
      freeAppAvailable: !account.freeAiAppUsed,
      freeBuildAvailable: !account.freeAiBuildUsed,
      minTokensToBuild: MIN_TOKENS_TO_BUILD,
      purchase: { min: MIN_PURCHASE_TOKENS, max: MAX_PURCHASE_TOKENS, centsPerToken: TOKEN_PRICE_CENTS },
      checkout: payments.clientConfig(account.billingCustomerId),
    });
  })
  .post("/checkout", validate("json", tokenCheckoutSchema), async (c) => {
    const result = await startTokenCheckout(c.get("user"), c.req.valid("json").tokens);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json({ purchaseId: result.purchaseId, transactionId: result.transactionId, url: result.url });
  })
  .get("/purchases/:id", async (c) => {
    const purchase = await tokenPurchaseStatus(c.get("user").id, c.req.param("id"));
    if (!purchase) {
      return c.json({ error: "Purchase not found" }, 404);
    }
    return c.json(purchase);
  });
