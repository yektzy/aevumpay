// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoicePay} from "../../src/InvoicePay.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs InvoicePay against the REAL tUSD8 on a local fork of Aevum testnet.
///         Run with: make test-fork   (or: forge test --match-path 'test/fork/*' --fork-url aevum --evm-version shanghai)
contract InvoicePayForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    function test_realTusd8_createAndPayStandard() public {
        address merchant = makeAddr("merchant");
        address buyer = makeAddr("buyer");
        InvoicePay invoicePay = new InvoicePay(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        bytes32 invoiceId = keccak256("fork-invoice-1");
        vm.prank(merchant);
        invoicePay.createInvoice(invoiceId, 5e6, 0, keccak256("Fork test invoice"));

        vm.startPrank(buyer);
        TUSD8.approve(address(invoicePay), 5e6);
        invoicePay.pay(invoiceId);
        vm.stopPrank();

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertTrue(invoicePay.isFullyPaid(invoiceId));
    }

    function test_realTusd8_payWithAuthorization() public {
        address merchant = makeAddr("merchant");
        (address buyer, uint256 key) = makeAddrAndKey("buyer");
        InvoicePay invoicePay = new InvoicePay(TUSD8);
        deal(address(TUSD8), buyer, 10e6);

        bytes32 invoiceId = keccak256("fork-invoice-2");
        vm.prank(merchant);
        invoicePay.createInvoice(invoiceId, 5e6, 0, keccak256("Fork gasless invoice"));

        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(invoicePay),
            value: 5e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: invoicePay.authorizationNonce(invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(makeAddr("relayer"));
        invoicePay.payWithAuthorization(invoiceId, buyer, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), 5e6);
        assertEq(TUSD8.balanceOf(buyer), 5e6);
        assertTrue(invoicePay.isFullyPaid(invoiceId));
        assertTrue(TUSD8.authorizationState(buyer, invoicePay.authorizationNonce(invoiceId)));
    }
}
