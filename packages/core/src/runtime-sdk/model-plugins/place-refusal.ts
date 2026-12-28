// Why a cloud doesn't serve a model in the place the person chose, Amazon's or Google's, in words for a person.
import type { WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import { locationRefusal } from "./bedrock";
import { googleRefusal } from "./google-cloud";

export const placeRefusal = (row: WinterModelDescriptor): string | undefined => locationRefusal(row) ?? googleRefusal(row);
