import type { Delivery } from "../types";
import { S } from "../strings";

/** A small muted mark on a message that waits for the next turn ("Queued"), or that was dropped ("Not delivered", and the
 *  engine's reason). Neutral: the danger tone only on the words "Not delivered". Draws nothing for a message with neither. */
export function DeliveryMark({ delivery }: { delivery: Delivery | undefined }) {
  if (delivery === undefined) return null;
  if (delivery.state === "queued") {
    return <span className="cl-conv-delivery" data-state="queued" data-delivery="queued">{S.deliveryQueued}</span>;
  }
  return (
    <span className="cl-conv-delivery" data-state="not_delivered" data-delivery="not_delivered" role="status">
      <span className="cl-conv-delivery__word">{S.deliveryNotDelivered}</span>
      {delivery.why !== undefined && <>{": "}<bdi className="cl-conv-delivery__why">{delivery.why}</bdi></>}
    </span>
  );
}
