import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Link2, Plus, RefreshCw, Search, Server, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  FieldGroup,
  Form,
  HStack,
  IconButton,
  Input,
  NativeSelect,
  NativeSelectOption,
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
} from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { ConfirmButton } from "@/components/confirm-button";
import { api, unwrap } from "@/lib/api";
import { appsQuery, registrarQuery } from "@/lib/queries";
import { formatDate } from "@/lib/format";
import { useApiMutation } from "@/hooks/use-api-mutation";

const formatPrice = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type Contact = {
  firstName: string;
  lastName: string;
  companyName: string | null;
  email: string;
  phoneCountryCode: string;
  phoneNumber: string;
  street: string;
  houseNumber: string;
  zipcode: string;
  city: string;
  state: string | null;
  country: string;
};

type ContactForm = Record<keyof Contact, string>;

const emptyContact: ContactForm = {
  firstName: "",
  lastName: "",
  companyName: "",
  email: "",
  phoneCountryCode: "",
  phoneNumber: "",
  street: "",
  houseNumber: "",
  zipcode: "",
  city: "",
  state: "",
  country: "",
};

const toForm = (contact: Contact | null): ContactForm => {
  if (!contact) {
    return emptyContact;
  }
  return { ...contact, companyName: contact.companyName ?? "", state: contact.state ?? "" };
};

const CONTACT_FIELDS: { key: keyof ContactForm; label: string; placeholder: string; required: boolean; type?: string }[] = [
  { key: "firstName", label: "First name", placeholder: "Jane", required: true },
  { key: "lastName", label: "Last name", placeholder: "Doe", required: true },
  { key: "companyName", label: "Company", placeholder: "Optional", required: false },
  { key: "email", label: "Email", placeholder: "jane@example.com", required: true, type: "email" },
  { key: "phoneCountryCode", label: "Phone country code", placeholder: "+1", required: true },
  { key: "phoneNumber", label: "Phone number", placeholder: "5551234567", required: true },
  { key: "street", label: "Street", placeholder: "Main Street", required: true },
  { key: "houseNumber", label: "Number", placeholder: "12", required: true },
  { key: "zipcode", label: "Postal code", placeholder: "10001", required: true },
  { key: "city", label: "City", placeholder: "New York", required: true },
  { key: "state", label: "State or region", placeholder: "Optional", required: false },
  { key: "country", label: "Country code", placeholder: "US", required: true },
];

const ContactDialog = ({
  open,
  onOpenChange,
  contact,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact: Contact | null;
  onSaved: () => void;
}) => {
  const [form, setForm] = useState<ContactForm>(() => toForm(contact));

  useEffect(() => {
    if (open) {
      setForm(toForm(contact));
    }
  }, [open, contact]);

  const save = useApiMutation({
    mutationFn: () =>
      unwrap(
        api.registrar.contact.$put({
          json: {
            ...form,
            companyName: form.companyName || undefined,
            state: form.state || undefined,
          },
        }),
      ),
    invalidate: [registrarQuery().all],
    success: "Contact saved",
    onSuccess: () => {
      onOpenChange(false);
      onSaved();
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <Form onSubmit={() => save.mutate(undefined)}>
          <DialogHeader>
            <DialogTitle>Registrant contact</DialogTitle>
          </DialogHeader>
          <FieldGroup cols={2}>
            {CONTACT_FIELDS.map((field) => (
              <Field key={field.key} label={field.label} htmlFor={`contact-${field.key}`} required={field.required}>
                <Input
                  id={`contact-${field.key}`}
                  type={field.type ?? "text"}
                  value={form[field.key]}
                  onChange={(event) => setForm((current) => ({ ...current, [field.key]: event.target.value }))}
                  placeholder={field.placeholder}
                  required={field.required}
                />
              </Field>
            ))}
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" loading={save.isPending}>
              Save contact
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
};

const RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "CAA", "SRV"] as const;

type RecordType = (typeof RECORD_TYPES)[number];

type DnsRecord = { name: string; type: RecordType; value: string; ttl: number; prio?: number };

const DnsDialog = ({ domain, onOpenChange }: { domain: { id: string; name: string } | null; onOpenChange: (open: boolean) => void }) => {
  const queryClient = useQueryClient();
  const records = useQuery({ ...registrarQuery().records(domain?.id ?? ""), enabled: !!domain });
  const [type, setType] = useState<RecordType>("A");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [ttl, setTtl] = useState("900");
  const [prio, setPrio] = useState("10");
  const needsPrio = type === "MX" || type === "SRV";

  const recordsKey = registrarQuery().records(domain?.id ?? "").queryKey;

  const add = useApiMutation({
    mutationFn: () => {
      const json: DnsRecord = { type, name: name.trim(), value: value.trim(), ttl: Number(ttl) };
      if (needsPrio) {
        json.prio = Number(prio);
      }
      return unwrap(api.registrar.domains[":id"].records.$post({ param: { id: domain?.id ?? "" }, json }));
    },
    success: "Record added",
    onSuccess: (data) => {
      queryClient.setQueryData(recordsKey, data);
      setName("");
      setValue("");
    },
  });

  const remove = useApiMutation({
    mutationFn: (record: { name: string; type: string; value: string; ttl: number; prio?: number }) => unwrap(api.registrar.domains[":id"].records.$delete({ param: { id: domain?.id ?? "" }, json: { ...record, type: record.type as RecordType } })),
    success: "Record removed",
    onSuccess: (data) => queryClient.setQueryData(recordsKey, data),
  });

  return (
    <Dialog open={!!domain} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>DNS for {domain?.name}</DialogTitle>
        </DialogHeader>
        <Stack gap={4}>
          <Form gap="sm" onSubmit={() => add.mutate(undefined)}>
            <FieldGroup cols={3}>
              <Field label="Type" htmlFor="dns-type">
                <NativeSelect id="dns-type" value={type} onChange={(event) => setType(event.target.value as RecordType)}>
                  {RECORD_TYPES.map((item) => (
                    <NativeSelectOption key={item} value={item}>
                      {item}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Name" htmlFor="dns-name">
                <Input id="dns-name" value={name} onChange={(event) => setName(event.target.value.toLowerCase())} placeholder="@" className="font-mono" />
              </Field>
              <Field label="TTL" htmlFor="dns-ttl">
                <Input id="dns-ttl" type="number" min={300} max={86400} value={ttl} onChange={(event) => setTtl(event.target.value)} required />
              </Field>
            </FieldGroup>
            <HStack gap={2} align="end">
              <Field label="Value" htmlFor="dns-value" className="flex-1">
                <Input id="dns-value" value={value} onChange={(event) => setValue(event.target.value)} placeholder="Value" className="font-mono" required />
              </Field>
              {needsPrio && (
                <Field label="Priority" htmlFor="dns-prio" className="w-28">
                  <Input id="dns-prio" type="number" min={0} value={prio} onChange={(event) => setPrio(event.target.value)} required />
                </Field>
              )}
              <Button type="submit" loading={add.isPending} disabled={!value.trim()}>
                <Plus />
                Add
              </Button>
            </HStack>
          </Form>
          {records.error && <Alert variant="danger">{records.error.message}</Alert>}
          {records.isLoading && <Skeleton className="h-32 w-full rounded-xl" />}
          {records.data && (
            <Table framed>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Value</TableHead>
                  <TableHead>TTL</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!records.data.records.length && <TableEmpty colSpan={5}>No records</TableEmpty>}
                {records.data.records.map((record) => (
                  <TableRow key={`${record.type}-${record.name}-${record.value}`}>
                    <TableCell className="font-mono text-xs">{record.type}</TableCell>
                    <TableCell className="font-mono text-xs">{record.name || "@"}</TableCell>
                    <TableCell className="max-w-xs truncate font-mono text-xs" title={record.value}>
                      {record.prio !== undefined && `${record.prio} `}
                      {record.value}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{record.ttl}</TableCell>
                    <TableCell>
                      <ConfirmButton
                        title={`Remove this ${record.type} record?`}
                        description={`${record.name || "@"} ${record.value}`}
                        confirmLabel="Remove"
                        onConfirm={() => remove.mutate(record)}
                      >
                        <IconButton icon={Trash2} label="Remove record" tooltip={false} />
                      </ConfirmButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Stack>
      </DialogContent>
    </Dialog>
  );
};

type AppOption = { id: string; name: string; projectName: string };

const ConnectDialog = ({
  domain,
  apps,
  onOpenChange,
}: {
  domain: { id: string; name: string } | null;
  apps: AppOption[];
  onOpenChange: (open: boolean) => void;
}) => {
  const [appId, setAppId] = useState("");
  const [subdomain, setSubdomain] = useState("");

  useEffect(() => {
    if (domain) {
      setAppId(apps[0]?.id ?? "");
      setSubdomain("");
    }
  }, [domain, apps]);

  const connect = useApiMutation({
    mutationFn: () => unwrap(api.registrar.domains[":id"].connect.$post({ param: { id: domain?.id ?? "" }, json: { appId, subdomain: subdomain.trim() } })),
    invalidate: [registrarQuery().all, appsQuery().all],
    onSuccess: (result) => {
      if (result.pending) {
        toast.warning(`${result.message} Verify it later from the app's Domains tab.`);
      } else {
        toast.success(result.message);
      }
      onOpenChange(false);
    },
  });

  let hostname = domain?.name ?? "";
  if (subdomain.trim()) {
    hostname = `${subdomain.trim()}.${hostname}`;
  }

  return (
    <Dialog open={!!domain} onOpenChange={onOpenChange}>
      <DialogContent>
        <Form onSubmit={() => connect.mutate(undefined)}>
          <DialogHeader>
            <DialogTitle>Connect {hostname} to an app</DialogTitle>
          </DialogHeader>
          {!apps.length && <Alert variant="warning">Create an app first.</Alert>}
          <Field label="App" htmlFor="connect-app" required>
            <NativeSelect id="connect-app" value={appId} onChange={(event) => setAppId(event.target.value)} required>
              {apps.map((app) => (
                <NativeSelectOption key={app.id} value={app.id}>
                  {app.projectName} / {app.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Subdomain" htmlFor="connect-subdomain">
            <Input
              id="connect-subdomain"
              value={subdomain}
              onChange={(event) => setSubdomain(event.target.value.toLowerCase())}
              placeholder="Empty for the root, or www"
              className="font-mono"
            />
          </Field>
          <DialogFooter>
            <Button type="submit" loading={connect.isPending} disabled={!appId}>
              <Link2 />
              Connect
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
};

const MAX_ORDER_POLLS = 60;

const useOrderReturn = () => {
  const [params, setParams] = useSearchParams();
  const orderId = params.get("order") ?? "";
  const queryClient = useQueryClient();
  const [polls, setPolls] = useState(0);
  const order = useQuery({
    ...registrarQuery().order(orderId),
    refetchInterval: (query) => {
      const status = query.state.data?.order.status;
      if (status === "COMPLETED" || status === "FAILED" || polls >= MAX_ORDER_POLLS) {
        return false;
      }
      return 3000;
    },
  });

  useEffect(() => {
    if (order.dataUpdatedAt) {
      setPolls((current) => current + 1);
    }
  }, [order.dataUpdatedAt]);

  const status = order.data?.order.status;
  useEffect(() => {
    if (!order.data || (status !== "COMPLETED" && status !== "FAILED")) {
      return;
    }
    if (status === "COMPLETED") {
      let action = "registered";
      if (order.data.order.kind === "RENEW") {
        action = "renewed";
      }
      toast.success(`${order.data.order.domainName} is ${action}`);
    } else {
      toast.error(order.data.order.error ?? "Domain order failed");
    }
    queryClient.invalidateQueries({ queryKey: registrarQuery().all });
    setParams({}, { replace: true });
  }, [status, order.data, queryClient, setParams]);

  if (!orderId || !order.data) {
    return null;
  }
  if (status === "COMPLETED" || status === "FAILED") {
    return null;
  }
  return order.data.order;
};

export const DomainsPage = () => {
  const { data, isLoading, error } = useQuery(registrarQuery().overview());
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const search = useQuery(registrarQuery().search(query));
  const [contactOpen, setContactOpen] = useState(false);
  const [pendingDomain, setPendingDomain] = useState<string | null>(null);
  const [dnsDomain, setDnsDomain] = useState<{ id: string; name: string } | null>(null);
  const [connectDomain, setConnectDomain] = useState<{ id: string; name: string } | null>(null);
  const processing = useOrderReturn();

  const checkout = useApiMutation({
    mutationFn: (domain: string) => unwrap(api.registrar.checkout.$post({ json: { domain } })),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  const renew = useApiMutation({
    mutationFn: (id: string) => unwrap(api.registrar.domains[":id"].renew.$post({ param: { id } })),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
  });

  const buy = (domain: string) => {
    if (!data?.contact) {
      setPendingDomain(domain);
      setContactOpen(true);
      return;
    }
    checkout.mutate(domain);
  };

  const onContactSaved = () => {
    if (pendingDomain) {
      checkout.mutate(pendingDomain);
      setPendingDomain(null);
    }
  };

  if (isLoading) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }
  if (error) {
    return <Alert variant="danger">{error.message}</Alert>;
  }
  if (!data) {
    return null;
  }

  const failedOrders = data.orders.filter((order) => order.status === "FAILED");

  return (
    <>
      <PageHeader
        title="Domains"
        action={
          <Button variant="secondary" onClick={() => setContactOpen(true)}>
            <UserRound />
            Registrant contact
          </Button>
        }
      />

      <Stack gap={8}>
        {processing && (
          <Alert variant="info" title={`Processing ${processing.domainName}`}>
            Payment received. This page updates when the registrar confirms.
          </Alert>
        )}
        {failedOrders.map((order) => (
          <Alert key={order.id} variant="danger" title={`${order.domainName} order failed`}>
            {order.error}
          </Alert>
        ))}

        <Card>
          <CardHeader>
            <CardTitle>Find a domain</CardTitle>
          </CardHeader>
          <CardContent>
            <Stack gap={4}>
              <Form gap="sm" className="sm:flex-row" onSubmit={() => setQuery(term.trim().toLowerCase())}>
                <Input aria-label="Domain" value={term} onChange={(event) => setTerm(event.target.value)} placeholder="mybrand or mybrand.com" className="font-mono" />
                <Button type="submit" loading={search.isFetching} disabled={!term.trim()} className="shrink-0">
                  <Search />
                  Search
                </Button>
              </Form>
              {search.error && <Alert variant="danger">{search.error.message}</Alert>}
              {search.data && (
                <Table framed>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Domain</TableHead>
                      <TableHead>Price per year</TableHead>
                      <TableHead className="w-32" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {search.data.results.map((result) => (
                      <TableRow key={result.domain}>
                        <TableCell className="font-mono text-sm">{result.domain}</TableCell>
                        <TableCell>
                          <Text as="span" tabular tone={result.available ? "default" : "muted"}>
                            {result.available && result.priceCents !== null && formatPrice(result.priceCents)}
                            {!result.available && result.premium && "Premium"}
                            {!result.available && !result.premium && "Taken"}
                          </Text>
                        </TableCell>
                        <TableCell className="text-right">
                          {result.available && (
                            <Button size="sm" loading={checkout.isPending && checkout.variables === result.domain} onClick={() => buy(result.domain)}>
                              Buy
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Stack>
          </CardContent>
        </Card>

        <Section title="Your domains">
          {!data.domains.length && <EmptyState size="sm" bordered icon={Globe} title="No domains yet" />}
          {!!data.domains.length && (
            <Table framed>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Renew by</TableHead>
                  <TableHead className="w-80" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.domains.map((domain) => (
                  <TableRow key={domain.id}>
                    <TableCell className="font-mono text-sm">{domain.name}</TableCell>
                    <TableCell>
                      <StatusBadge status={domain.status} />
                    </TableCell>
                    <TableCell>
                      <Text as="span" size="sm" tone="muted">
                        {formatDate(domain.expiresAt)}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <HStack gap={2} justify="end">
                        <Button variant="secondary" size="sm" onClick={() => setDnsDomain(domain)}>
                          <Server />
                          DNS
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => setConnectDomain(domain)}>
                          <Link2 />
                          Connect
                        </Button>
                        <Button variant="secondary" size="sm" loading={renew.isPending && renew.variables === domain.id} onClick={() => renew.mutate(domain.id)}>
                          <RefreshCw />
                          Renew
                        </Button>
                      </HStack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>

        {!!data.orders.length && (
          <Section title="Orders">
            <Table framed>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.orders.map((order) => (
                  <TableRow key={order.id}>
                    <TableCell className="font-mono text-sm">{order.domainName}</TableCell>
                    <TableCell>{order.kind === "RENEW" ? "Renewal" : "Registration"}</TableCell>
                    <TableCell>
                      <Text as="span" tabular>
                        {formatPrice(order.priceCents)}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={order.status} />
                    </TableCell>
                    <TableCell>
                      <Text as="span" size="sm" tone="muted">
                        {formatDate(order.createdAt)}
                      </Text>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        )}
      </Stack>

      <ContactDialog open={contactOpen} onOpenChange={setContactOpen} contact={data.contact} onSaved={onContactSaved} />
      <DnsDialog domain={dnsDomain} onOpenChange={(open) => !open && setDnsDomain(null)} />
      <ConnectDialog domain={connectDomain} apps={data.apps} onOpenChange={(open) => !open && setConnectDomain(null)} />
    </>
  );
};
