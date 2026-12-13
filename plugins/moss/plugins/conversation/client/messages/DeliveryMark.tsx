import { STOPPED_BEFORE_RUN_WHY, type Delivery } from "../types";
import { S } from "../strings";

/** A small muted mark on a message that waits for the next turn ("Queued"), or that was dropped ("Not delivered", and the
 *  engine's reason). Neutral: the danger tone only on the words "Not delivered". A message the person stopped before it ran
 *  reads "Not run: you pressed Stop before it ran", wholly muted: it is what they asked for, not a fault. Draws nothing for a message with neither. */
export function DeliveryMark({ delivery }: { delivery: Delivery | undefined }) {
  if (delivery === undefined) return null;
  if (delivery.state === "queued") {
    return <span className="cl-conv-delivery" data-state="queued" data-delivery="queued">{S.deliveryQueued}</span>;
  }
  if (delivery.why === STOPPED_BEFORE_RUN_WHY) {
    return <span className="cl-conv-delivery" data-state="not_run" data-delivery="not_run" role="status">{S.deliveryNotRun}</span>;
  }
  return (
    <span className="cl-conv-delivery" data-state="not_delivered" data-delivery="not_delivered" role="status">
      <span className="cl-conv-delivery__word">{S.deliveryNotDelivered}</span>
      {delivery.why !== undefined && <>{": "}<bdi className="cl-conv-delivery__why">{delivery.why}</bdi></>}
    </span>
  );
}
