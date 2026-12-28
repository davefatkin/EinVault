import { describe, it, expect } from 'vitest';
import {
	currencyDigits,
	formatMoney,
	moneyInput,
	parseMoney,
	sumMoney,
	isValidCurrency,
	COMMON_CURRENCIES
} from './money';

describe('money', () => {
	it('knows currency digits', () => {
		expect(currencyDigits('USD')).toBe(2);
		expect(currencyDigits('JPY')).toBe(0);
	});
	it('parses input into minor units', () => {
		expect(parseMoney('12.34', 'USD')).toBe(1234);
		expect(parseMoney('12,5', 'EUR')).toBe(1250);
		expect(parseMoney('12', 'USD')).toBe(1200);
		expect(parseMoney('1500', 'JPY')).toBe(1500);
		expect(parseMoney('', 'USD')).toBeNull();
		expect(parseMoney('  ', 'USD')).toBeNull();
	});
	it('rejects bad input', () => {
		expect(parseMoney('1.5', 'JPY')).toBe('invalid');
		expect(parseMoney('-1', 'USD')).toBe('invalid');
		expect(parseMoney('1.234', 'USD')).toBe('invalid');
		expect(parseMoney('abc', 'USD')).toBe('invalid');
		expect(parseMoney('1.2.3', 'USD')).toBe('invalid');
	});
	it('formats minor units', () => {
		expect(formatMoney(1234, 'USD', 'en')).toBe('$12.34');
		expect(formatMoney(1500, 'JPY', 'en')).toBe('¥1,500');
	});
	it('writes an amount the way parseMoney reads it', () => {
		expect(moneyInput(1400, 'USD')).toBe('14.00');
		expect(moneyInput(5, 'USD')).toBe('0.05');
		expect(moneyInput(1500, 'JPY')).toBe('1500');
		for (const currency of ['USD', 'JPY', 'KWD'])
			for (const minor of [1, 99, 100, 123456])
				expect(parseMoney(moneyInput(minor, currency), currency)).toBe(minor);
	});
	it('adds up typed amounts, skipping blanks, unless one is invalid', () => {
		expect(sumMoney(['60', '14,5', ''], 'USD')).toBe(7450);
		expect(sumMoney(['60', '1,234'], 'USD')).toBe('invalid');
	});
	it('supports Chinese yuan in the picker, minor units and display', () => {
		expect(COMMON_CURRENCIES).toContain('CNY');
		expect(isValidCurrency('CNY')).toBe(true);
		expect(currencyDigits('CNY')).toBe(2);
		expect(parseMoney('128.50', 'CNY')).toBe(12850);
		expect(parseMoney('0.01', 'CNY')).toBe(1);
		expect(parseMoney('1.001', 'CNY')).toBe('invalid');
		expect(formatMoney(12850, 'CNY', 'en')).toBe('CN¥128.50');
		expect(formatMoney(12850, 'CNY', 'zh-CN')).toMatch(/^[¥￥]128\.50$/);
	});
	it('supports Czech koruna in the picker, minor units and display', () => {
		expect(COMMON_CURRENCIES).toContain('CZK');
		expect(currencyDigits('CZK')).toBe(2);
		expect(parseMoney('128,50', 'CZK')).toBe(12850);
		expect(formatMoney(12850, 'CZK', 'en')).toMatch(/^CZK\s128\.50$/);
		expect(formatMoney(12850, 'CZK', 'cs')).toMatch(/^128,50\sKč$/);
	});
	it('supports Indian rupee in the picker, minor units and display', () => {
		expect(COMMON_CURRENCIES).toContain('INR');
		expect(currencyDigits('INR')).toBe(2);
		expect(parseMoney('128.50', 'INR')).toBe(12850);
		expect(formatMoney(12850, 'INR', 'en')).toBe('₹128.50');
		expect(formatMoney(123456750, 'INR', 'en-IN')).toBe('₹12,34,567.50');
	});
	it('validates codes', () => {
		expect(isValidCurrency('USD')).toBe(true);
		expect(isValidCurrency('XYZ')).toBe(false);
	});
});
