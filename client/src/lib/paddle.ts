import { useEffect, useRef, useState } from "react";
import { initializePaddle, type Paddle, type PaddleEventData } from "@paddle/paddle-js";

export type PaddleConfig = { environment: "sandbox" | "production"; clientToken: string; customerId: string | null };

export const usePaddle = (config: PaddleConfig | undefined, onEvent: (event: PaddleEventData) => void) => {
  const [paddle, setPaddle] = useState<Paddle>();
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!config) {
      return;
    }
    let active = true;
    let pwCustomer: { id: string } | undefined;
    if (config.customerId) {
      pwCustomer = { id: config.customerId };
    }
    initializePaddle({
      environment: config.environment,
      token: config.clientToken,
      pwCustomer,
      eventCallback: (event) => onEventRef.current(event),
    }).then((instance) => {
      if (active && instance) {
        setPaddle(instance);
      }
    });
    return () => {
      active = false;
    };
  }, [config?.environment, config?.clientToken, config?.customerId]);

  return paddle;
};

export const usePricePreview = (paddle: Paddle | undefined, priceId: string | undefined, country: string | null | undefined) => {
  const [price, setPrice] = useState<string>();

  useEffect(() => {
    if (!paddle || !priceId) {
      return;
    }
    let active = true;
    const params: Parameters<Paddle["PricePreview"]>[0] = { items: [{ priceId, quantity: 1 }] };
    if (country) {
      params.address = { countryCode: country };
    }
    paddle
      .PricePreview(params)
      .then((result) => {
        const item = result.data.details.lineItems[0];
        if (active && item) {
          setPrice(item.formattedUnitTotals.total);
        }
      })
      .catch((error) => console.error("[paddle] price preview failed", error));
    return () => {
      active = false;
    };
  }, [paddle, priceId, country]);

  return price;
};
