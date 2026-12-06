import { configureStore } from "@reduxjs/toolkit";
import { salesSlice } from "@/app/dashboard/sales/_store/salesSlice";
import { expensesSlice } from "@/app/dashboard/expenses/_store/expensesSlice";
import { purchasesSlice } from "@/app/dashboard/purchases/_store/purchasesSlice";
import { inventorySlice } from "@/app/dashboard/inventory/_store/inventorySlice";
import { advancedInventorySlice } from "@/app/dashboard/inventory/_store/advancedInventorySlice";
import { transfersSlice } from "@/app/dashboard/inventory/_store/transfersSlice";
import { auditLogsSlice } from "./slices/auditLogsSlice";
import { usersSlice } from "@/app/dashboard/users/_store/usersSlice";
import { currentUserSlice } from "./slices/currentUserSlice";
import { companyProfileSlice } from "./slices/companyProfileSlice";
import { integrationsSlice } from "@/app/dashboard/integrations/_store/integrationsSlice";
import { dropshippingSlice } from "@/app/dashboard/dropshipping/_store/dropshippingSlice";
import { payoutsSlice } from "@/app/dashboard/payouts/_store/payoutsSlice";
import { moneyAccountsSlice } from "./slices/moneyAccountsSlice";
import { accountLedgerSlice } from "@/app/dashboard/accounts/_store/accountLedgerSlice";
import { listingsSlice } from "@/app/dashboard/listings/_store/listingsSlice";
import { messagesSlice } from "@/app/dashboard/messages/_store/messagesSlice";
import { notificationsSlice } from "./slices/notificationsSlice";
import { supportSlice } from "@/app/dashboard/support/_store/supportSlice";

export const makeStore = () =>
  configureStore({
    reducer: {
      sales: salesSlice.reducer,
      expenses: expensesSlice.reducer,
      purchases: purchasesSlice.reducer,
      inventory: inventorySlice.reducer,
      advancedInventory: advancedInventorySlice.reducer,
      stockTransfers: transfersSlice.reducer,
      auditLogs: auditLogsSlice.reducer,
      users: usersSlice.reducer,
      currentUser: currentUserSlice.reducer,
      companyProfile: companyProfileSlice.reducer,
      integrations: integrationsSlice.reducer,
      dropshipping: dropshippingSlice.reducer,
      payouts: payoutsSlice.reducer,
      moneyAccounts: moneyAccountsSlice.reducer,
      accountLedger: accountLedgerSlice.reducer,
      listings: listingsSlice.reducer,
      messages: messagesSlice.reducer,
      notifications: notificationsSlice.reducer,
      support: supportSlice.reducer,
    },
  });

// Types
export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore["getState"]>;
export type AppDispatch = AppStore["dispatch"];
