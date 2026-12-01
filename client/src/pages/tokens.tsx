import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { PaddleEventData } from "@paddle/paddle-js";
import { Alert, Button, Card, Heading, HStack, Input, SegmentedControl, Separator, Skeleton, Slider, Stack, Text } from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api";
import { tokensQuery } from "@/lib/queries";
import { usePaddle } from "@/lib/paddle";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { useAuth } from "@/providers/auth-provider";

const POLL_MS = 3000;
const POLL_LIMIT_MS = 2 * 60 * 1000;
const STEP = 100;
const PRESETS = [1000, 2500, 5000, 10000, 25000];

const formatUsd = (cents: number) => {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
};

export const TokensPage = () => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [amount, setAmount] = useState("2500");
  const [purchaseId, setPurchaseId] = useState<string | null>(null);
  const pendingPurchase = useRef<string | null>(null);
  const { data, isLoading, error } = useQuery(tokensQuery().summary());

  const purchase = useQuery({
    queryKey: [...tokensQuery().all, "purchase", purchaseId],
    queryFn: () => unwrap(api.tokens.purchases[":id"].$get({ param: { id: purchaseId as string } })),
    enabled: !!purchaseId,
    refetchInterval: (query) => {
      if (query.state.data?.status === "PAID") {
        return false;
      }
      return POLL_MS;
    },
  });

  useEffect(() => {
    if (purchase.data?.status !== "PAID") {
      return;
    }
    toast.success(`${purchase.data.tokens.toLocaleString("en-US")} tokens added`);
    setPurchaseId(null);
    queryClient.invalidateQueries({ queryKey: tokensQuery().all });
  }, [purchase.data, queryClient]);

  useEffect(() => {
    if (!purchaseId) {
      return;
    }
    const timer = setTimeout(() => setPurchaseId(null), POLL_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [purchaseId]);

  const onPaddleEvent = useCallback((event: PaddleEventData) => {
    if (event.name === "checkout.completed" && pendingPurchase.current) {
      setPurchaseId(pendingPurchase.current);
      pendingPurchase.current = null;
    }
  }, []);

  const paddle = usePaddle(data?.checkout, onPaddleEvent);

  const buy = useApiMutation({
    mutationFn: (tokens: number) => unwrap(api.tokens.checkout.$post({ json: { tokens } })),
    onSuccess: ({ purchaseId: id, transactionId }) => {
      if (!paddle || !user) {
        return;
      }
      pendingPurchase.current = id;
      paddle.Checkout.open({ transactionId, customer: { email: user.email } });
    },
  });

  if (isLoading) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }
  if (error) {
    return <Alert variant="danger">{error.message}</Alert>;
  }
  if (!data) {
    return null;
  }

  const tokens = Number(amount);
  const valid = Number.isInteger(tokens) && tokens >= data.purchase.min && tokens <= data.purchase.max;
  let sliderValue = data.purchase.min;
  if (Number.isFinite(tokens)) {
    sliderValue = Math.min(Math.max(tokens, data.purchase.min), data.purchase.max);
  }
  const presets = PRESETS.filter((preset) => preset >= data.purchase.min && preset <= data.purchase.max);
  let preset = "";
  if (presets.includes(tokens)) {
    preset = String(tokens);
  }
  let total = "-";
  let after = "-";
  if (valid) {
    total = formatUsd(tokens * data.purchase.centsPerToken);
    after = (data.balance + tokens).toLocaleString("en-US");
  }

  return (
    <>
      <PageHeader title="AI Tokens" />
      <Card className="grid gap-0 overflow-hidden py-0 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Stack gap={6} className="p-6">
          <Stack gap={1}>
            <Text size="sm" tone="muted">
              How many tokens?
            </Text>
            <HStack align="baseline" gap={2}>
              <Input
                aria-label="Tokens"
                type="number"
                inputMode="numeric"
                min={data.purchase.min}
                max={data.purchase.max}
                step={1}
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="h-auto w-44 border-0 bg-transparent p-0 text-[36px] font-medium tracking-[-0.04em] tabular-nums shadow-none [appearance:textfield] focus-visible:ring-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <Text as="span" tone="muted">
                tokens
              </Text>
            </HStack>
            {amount && !valid && (
              <Text size="xs" tone="danger" role="alert">
                Choose between {data.purchase.min.toLocaleString("en-US")} and {data.purchase.max.toLocaleString("en-US")} tokens
              </Text>
            )}
          </Stack>
          <Stack gap={2}>
            <Slider
              aria-label="Tokens"
              min={data.purchase.min}
              max={data.purchase.max}
              step={STEP}
              value={[sliderValue]}
              onValueChange={([next]) => setAmount(String(next))}
            />
            <HStack justify="between">
              <Text size="xs" tone="muted" tabular>
                {data.purchase.min.toLocaleString("en-US")}
              </Text>
              <Text size="xs" tone="muted" tabular>
                {data.purchase.max.toLocaleString("en-US")}
              </Text>
            </HStack>
          </Stack>
          <SegmentedControl
            aria-label="Quick amounts"
            value={preset}
            onValueChange={(next) => setAmount(next)}
            options={presets.map((value) => ({ value: String(value), label: value.toLocaleString("en-US") }))}
            className="self-start"
          />
        </Stack>
        <Stack gap={5} className="border-t border-border bg-surface-2 p-6 lg:border-t-0 lg:border-l">
          <Stack gap={3}>
            <HStack justify="between">
              <Text size="sm" tone="muted">
                Current balance
              </Text>
              <Text size="sm" tabular>
                {data.balance.toLocaleString("en-US")}
              </Text>
            </HStack>
            <HStack justify="between">
              <Text size="sm" tone="muted">
                Price per token
              </Text>
              <Text size="sm" tabular>
                {formatUsd(data.purchase.centsPerToken)}
              </Text>
            </HStack>
            <HStack justify="between">
              <Text size="sm" tone="muted">
                Balance after purchase
              </Text>
              <Text size="sm" tabular>
                {after}
              </Text>
            </HStack>
          </Stack>
          <Separator />
          <HStack justify="between" align="baseline">
            <Text tone="muted">Total</Text>
            <Heading level={3} size="xl" className="tabular-nums">
              {total}
            </Heading>
          </HStack>
          <Button block loading={buy.isPending || !!purchaseId} disabled={!paddle || !valid} onClick={() => buy.mutate(tokens)}>
            Buy tokens
          </Button>
        </Stack>
      </Card>
    </>
  );
};
