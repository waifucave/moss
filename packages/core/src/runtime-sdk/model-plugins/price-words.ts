/** An amount as money is written: whole dollars plain, any cents with two decimals. A price in parts of a cent keeps every digit it has. */
const dollars = (usd: number): string => {
  const cents = String(usd).split(".")[1];
  return cents?.length === 1 ? `$${usd}0` : `$${usd}`;
};

/** What a model costs at the chosen place, as the model lists say it on every surface. */
export const rateWords = (input: number, output: number): string => `${dollars(input)} in · ${dollars(output)} out / 1M tokens`;
