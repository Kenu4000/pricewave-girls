import { prisma } from "@/lib/prisma";
import {
  upsertProductSnapshots,
  type ProductSnapshotInput,
} from "@/lib/product-snapshots";
import {
  productConditionStateFromFetched,
  regularSalePriceFromFetched,
  timeSaleEndAtFromFetched,
  timeSaleStateFromFetched,
} from "@/lib/time-sale";

export type TimeSaleTransition = {
  previousIsTimeSale: boolean;
  currentIsTimeSale: boolean;
  previousSalePrice: number | null;
  currentSalePrice: number | null;
};

export function shouldSuppressSalePriceChange(transition: TimeSaleTransition): boolean {
  return (
    transition.previousSalePrice !== transition.currentSalePrice &&
    (transition.previousIsTimeSale || transition.currentIsTimeSale)
  );
}

export async function upsertProductSnapshotsWithTimeSale(
  inputs: ProductSnapshotInput[],
  options: { notify?: boolean } = {},
) {
  if (inputs.length === 0) return [];

  const existingProducts = await prisma.product.findMany({
    where: { surugayaUrl: { in: inputs.map((input) => input.surugayaUrl) } },
    select: {
      id: true,
      surugayaUrl: true,
      latestSalePrice: true,
      latestRegularSalePrice: true,
      salePriceChangedAt: true,
      isTimeSale: true,
      timeSaleStartedAt: true,
      timeSaleEndsAt: true,
    },
  });
  const existingByUrl = new Map(
    existingProducts.map((product) => [product.surugayaUrl, product]),
  );
  const startedAt = new Date();

  const products = await upsertProductSnapshots(inputs, options);
  const productIds = products.map((product) => product.id);
  // Fetch only one latest inserted history ID per product. Returning a full
  // lifetime of observations to Node on every crawl becomes expensive as the
  // database grows, even though we update only the just-inserted history.
  const latestHistories = await prisma.priceHistory.groupBy({
    by: ["productId"],
    where: { productId: { in: productIds } },
    _max: { id: true },
  });
  const latestHistoryIdByProduct = new Map<number, number>();
  for (const history of latestHistories) {
    if (history._max.id !== null) {
      latestHistoryIdByProduct.set(history.productId, history._max.id);
    }
  }

  const operations = [];
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    const product = products[index];
    if (!product) continue;

    const previous = existingByUrl.get(input.surugayaUrl);
    const currentIsTimeSale = timeSaleStateFromFetched(input.fetched);
    const previousIsTimeSale = previous?.isTimeSale ?? false;
    const conditionState = productConditionStateFromFetched(input.fetched);
    const parsedRegularSalePrice = regularSalePriceFromFetched(
      input.fetched,
      currentIsTimeSale,
    );
    const regularSalePrice = currentIsTimeSale
      ? (parsedRegularSalePrice ??
        previous?.latestRegularSalePrice ??
        (previous && !previous.isTimeSale ? previous.latestSalePrice : null))
      : input.fetched.salePrice;
    const parsedTimeSaleEndsAt = timeSaleEndAtFromFetched(
      input.fetched,
      currentIsTimeSale,
    );
    const timeSaleEndsAt = currentIsTimeSale
      ? (parsedTimeSaleEndsAt ?? (previousIsTimeSale ? previous?.timeSaleEndsAt ?? null : null))
      : null;
    const timeSaleStartedAt = currentIsTimeSale
      ? (previousIsTimeSale ? previous?.timeSaleStartedAt ?? startedAt : startedAt)
      : null;
    const suppressSalePriceChange =
      previous !== undefined &&
      shouldSuppressSalePriceChange({
        previousIsTimeSale,
        currentIsTimeSale,
        previousSalePrice: previous.latestSalePrice,
        currentSalePrice: input.fetched.salePrice,
      });

    operations.push(
      prisma.product.update({
        where: { id: product.id },
        data: {
          previousIsTimeSale,
          isTimeSale: currentIsTimeSale,
          condition: conditionState.condition,
          conditionRank: conditionState.conditionRank,
          latestRegularSalePrice: regularSalePrice,
          timeSaleStartedAt,
          timeSaleEndsAt,
          ...(suppressSalePriceChange
            ? { salePriceChangedAt: previous?.salePriceChangedAt ?? null }
            : {}),
        },
      }),
    );

    const historyId = latestHistoryIdByProduct.get(product.id);
    if (historyId !== undefined) {
      operations.push(
        prisma.priceHistory.update({
          where: { id: historyId },
          data: {
            isTimeSale: currentIsTimeSale,
            regularSalePrice,
            condition: conditionState.condition,
            conditionRank: conditionState.conditionRank,
            timeSaleEndsAt,
          },
        }),
      );
    }

    if (suppressSalePriceChange && previous) {
      operations.push(
        prisma.priceChange.deleteMany({
          where: {
            productId: product.id,
            type: "sale",
            previousPrice: previous.latestSalePrice,
            currentPrice: input.fetched.salePrice,
            changedAt: { gte: startedAt },
          },
        }),
      );
    }
  }

  if (operations.length > 0) await prisma.$transaction(operations);
  return products.map((product, index) => {
    const input = inputs[index];
    const conditionState = input
      ? productConditionStateFromFetched(input.fetched)
      : { condition: null, conditionRank: "A" as const };
    return { ...product, ...conditionState };
  });
}
