import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import type { PaddleEventData } from "@paddle/paddle-js";
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  Grid,
  Heading,
  HStack,
  List,
  ListItem,
  Section,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  UsageMeter,
} from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api";
import { billingQuery } from "@/lib/queries";
import { formatBytes, formatDate } from "@/lib/format";
import { usePaddle, usePricePreview } from "@/lib/paddle";
import { buildTiers, type PaidPlanId, type PlanId, type Tier } from "@/lib/tiers";
import { cn } from "@/lib/utils";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { useAuth } from "@/providers/auth-provider";

const POLL_MS = 3000;
const POLL_LIMIT_MS = 2 * 60 * 1000;

export const SubscriptionPage = () => {
  const { user } = useAuth();
  const [awaitingPlan, setAwaitingPlan] = useState<PaidPlanId | null>(null);
  const pendingPlan = useRef<PaidPlanId | null>(null);
  const [switchTo, setSwitchTo] = useState<Tier | null>(null);

  const { data, isLoading, error } = useQuery({
    ...billingQuery().overview(),
    refetchInterval: (query) => {
      if (awaitingPlan && query.state.data?.plan.id !== awaitingPlan) {
        return POLL_MS;
      }
      return false;
    },
  });

  useEffect(() => {
    if (awaitingPlan && data?.plan.id === awaitingPlan) {
      toast.success(`Welcome to ${data.plan.name}`);
      setAwaitingPlan(null);
    }
  }, [awaitingPlan, data?.plan.id, data?.plan.name]);

  useEffect(() => {
    if (!awaitingPlan) {
      return;
    }
    const timer = setTimeout(() => setAwaitingPlan(null), POLL_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingPlan]);

  const onPaddleEvent = useCallback((event: PaddleEventData) => {
    if (event.name === "checkout.completed") {
      setAwaitingPlan(pendingPlan.current);
    }
  }, []);

  const paddle = usePaddle(data?.checkout, onPaddleEvent);
  const proPrice = usePricePreview(paddle, data?.checkout.priceIds.PRO, data?.checkout.country);
  const enterprisePrice = usePricePreview(paddle, data?.checkout.priceIds.ENTERPRISE, data?.checkout.country);

  const subscribe = (tier: Tier) => {
    if (!paddle || !user || !tier.priceId || tier.id === "FREE") {
      return;
    }
    pendingPlan.current = tier.id;
    paddle.Checkout.open({
      items: [{ priceId: tier.priceId, quantity: 1 }],
      customer: { email: user.email },
      customData: { user_id: user.id },
    });
  };

  const [confirmCancel, setConfirmCancel] = useState(false);

  const cancel = useApiMutation({
    mutationFn: () => unwrap(api.billing.cancel.$post()),
    invalidate: [billingQuery().all],
    success: "Subscription cancelled",
    onSuccess: () => setConfirmCancel(false),
  });

  const resume = useApiMutation({
    mutationFn: () => unwrap(api.billing.resume.$post()),
    invalidate: [billingQuery().all],
    success: "Subscription resumed",
  });

  const change = useApiMutation({
    mutationFn: (plan: PaidPlanId) => unwrap(api.billing.change.$post({ json: { plan } })),
    invalidate: [billingQuery().all],
    success: "Plan switched",
    onSuccess: () => setSwitchTo(null),
  });

  const portal = useApiMutation({
    mutationFn: () => unwrap(api.billing.portal.$get()),
    onSuccess: ({ url }) => {
      window.open(url, "_blank", "noopener");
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

  const tiers = buildTiers(data.plans, data.checkout.priceIds);
  const prices: Record<PlanId, string | undefined> = { FREE: undefined, PRO: proPrice, ENTERPRISE: enterprisePrice };
  const canUpgrade = !data.subscription || data.subscription.status === "EXPIRED";
  const canSwitch = data.subscription?.status === "ACTIVE";
  let periodEnd = "";
  if (data.subscription?.renewsAt) {
    periodEnd = ` (${formatDate(data.subscription.renewsAt)})`;
  }
  let billingLabel = "No subscription";
  if (data.subscription?.status === "ACTIVE" && data.subscription.renewsAt) {
    billingLabel = `Renews ${formatDate(data.subscription.renewsAt)}`;
  } else if (data.subscription?.status === "CANCELLED" && data.subscription.endsAt) {
    billingLabel = `Ends ${formatDate(data.subscription.endsAt)}`;
  } else if (data.subscription?.status === "PAST_DUE") {
    billingLabel = "Payment failed";
  }

  return (
    <>
      <PageHeader
        title="Subscription"
        action={
          data.subscription && (
            <Button variant="secondary" loading={portal.isPending} onClick={() => portal.mutate(undefined)}>
              Manage billing
            </Button>
          )
        }
      />

      <Stack gap={8}>
        {data.subscription?.status === "PAST_DUE" && (
          <Alert variant="danger" title="Payment failed">
            Your last payment failed, so your account is on the Free plan and apps, databases and storage beyond its limits are paused. Update your payment method in Manage billing.
          </Alert>
        )}

        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <div className="flex min-w-0 items-baseline gap-3 border-b border-border px-4 py-3">
            <span className="text-sm font-medium text-foreground">{data.plan.name} plan</span>
            <span className="truncate text-xs text-muted-foreground">{billingLabel}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Apps", used: data.usage.apps, limit: data.plan.apps },
              { label: "Databases", used: data.usage.databases, limit: data.plan.databases },
              { label: "Storage buckets", used: data.usage.buckets, limit: data.plan.buckets },
              { label: "Build minutes this month", used: data.usage.buildMinutes, limit: data.plan.buildMinutesPerMonth },
            ].map((item) => (
              <UsageMeter
                key={item.label}
                label={item.label}
                used={item.used}
                limit={item.limit}
                className="border-b border-border px-4 py-4 last:border-b-0 sm:odd:border-r sm:[&:nth-child(n+3)]:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0"
              />
            ))}
          </div>
        </div>

        <Grid cols={3} gap={4}>
          {tiers.map((plan) => {
            const current = plan.id === data.plan.id;
            const paid = plan.id !== "FREE";
            const showRenewal = current && paid && data.subscription?.status === "ACTIVE" && !!data.subscription.renewsAt;
            const showCancelled = current && paid && data.subscription?.status === "CANCELLED" && !!data.subscription.endsAt;
            const showSwitch = paid && !current && canSwitch;
            const showFooter = paid && (canUpgrade || showRenewal || showCancelled || showSwitch);
            return (
              <Card key={plan.id} className={cn(current && "border-accent-green/60 ring-1 ring-accent-green/30")}>
                <CardHeader className="gap-3">
                  <HStack justify="between" gap={2}>
                    <Text as="span" weight="medium">
                      {plan.name}
                    </Text>
                    {current && <Badge variant="success">Current plan</Badge>}
                  </HStack>
                  <Text size="sm" tone="muted">
                    {plan.description}
                  </Text>
                  <HStack align="baseline" gap={1}>
                    <Heading level={3} size="2xl" className="tabular-nums">
                      {prices[plan.id] ?? `$${plan.basePrice}`}
                    </Heading>
                    <Text as="span" tone="muted">
                      /month
                    </Text>
                  </HStack>
                </CardHeader>
                <CardContent className="flex-1">
                  <List variant="check" gap={3}>
                    {plan.features.map((feature) => (
                      <ListItem key={feature} icon={Check}>
                        {feature}
                      </ListItem>
                    ))}
                  </List>
                </CardContent>
                {showFooter && (
                  <CardFooter className="flex-wrap justify-between gap-3">
                    {canUpgrade && (
                      <Button block loading={awaitingPlan === plan.id} disabled={!paddle || !!awaitingPlan} onClick={() => subscribe(plan)}>
                        Upgrade to {plan.name}
                      </Button>
                    )}
                    {showSwitch && (
                      <Button block variant="secondary" onClick={() => setSwitchTo(plan)}>
                        Switch to {plan.name}
                      </Button>
                    )}
                    {showRenewal && data.subscription?.renewsAt && (
                      <>
                        <Text size="sm" tone="muted">
                          Renews {formatDate(data.subscription.renewsAt)}
                        </Text>
                        <Button variant="secondary" size="sm" onClick={() => setConfirmCancel(true)}>
                          Cancel subscription
                        </Button>
                      </>
                    )}
                    {showCancelled && data.subscription?.endsAt && (
                      <>
                        <Text size="sm" tone="muted">
                          Cancelled, ends {formatDate(data.subscription.endsAt)}
                        </Text>
                        <Button variant="secondary" size="sm" loading={resume.isPending} onClick={() => resume.mutate(undefined)}>
                          Resume subscription
                        </Button>
                      </>
                    )}
                  </CardFooter>
                )}
              </Card>
            );
          })}
        </Grid>

        <Section title="Usage by project">
          <Table framed>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Apps</TableHead>
                <TableHead>Databases</TableHead>
                <TableHead>Storage buckets</TableHead>
                <TableHead>Database size</TableHead>
                <TableHead>Storage size</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data.projects.length && <TableEmpty colSpan={6}>No projects</TableEmpty>}
              {data.projects.map((project) => (
                <TableRow key={project.id}>
                  <TableCell>
                    <Text as="span" weight="medium">
                      {project.name}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" tabular>
                      {project.usage.apps}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" tabular>
                      {project.usage.databases}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" tabular>
                      {project.usage.buckets}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" tabular>
                      {formatBytes(project.usage.dbBytes)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" tabular>
                      {formatBytes(project.usage.storageBytes)}
                    </Text>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      </Stack>
      <AlertDialog open={!!switchTo} onOpenChange={(open) => !open && setSwitchTo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Switch to {switchTo?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The new plan starts now. You pay or are credited the difference for the rest of this billing period, and your limits change right away.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep {data.plan.name}</AlertDialogCancel>
            <AlertDialogAction
              disabled={change.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (switchTo && switchTo.id !== "FREE") {
                  change.mutate(switchTo.id);
                }
              }}
            >
              Switch to {switchTo?.name}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel {data.plan.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              You keep {data.plan.name} until the end of this billing period{periodEnd}. After that your account moves to Free, and apps, databases and storage beyond its limits are paused.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep {data.plan.name}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                cancel.mutate(undefined);
              }}
            >
              Cancel subscription
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
