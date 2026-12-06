import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Form } from "@/components/ui/form";
import { Input } from "@/components/ui/input";

export const CreateResourceDialog = ({
  title,
  placeholder,
  isPending,
  onSubmit,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  placeholder: string;
  isPending: boolean;
  onSubmit: (name: string) => Promise<unknown>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: React.ReactNode;
}) => {
  const [name, setName] = useState("");

  const submit = async () => {
    await onSubmit(name.trim());
    setName("");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <Form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <Field label="Name" htmlFor="resource-name">
            <Input
              id="resource-name"
              value={name}
              onChange={(event) => setName(event.target.value.toLowerCase())}
              placeholder={placeholder}
              autoFocus
              required
            />
          </Field>
          {children}
          <DialogFooter>
            <Button type="submit" loading={isPending} disabled={!name.trim()}>
              {isPending ? "Creating..." : "Create"}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
};
